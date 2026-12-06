/**
 * Re-file a pass bought by card at the door but recorded later as cash.
 *
 *   --user=ID           the member
 *   --order=ID          the order that was recorded (from memberlookup)
 *   --night=YYYY-MM-DD  the rehearsal where they tapped the Square terminal
 *   --present=YYYY-MM-DD[,…]  rehearsals they attended on this pass
 *   --payment=ID        the Square payment, only if more than one could match
 *   --apply             write it; without this, a preview
 *
 * The case it was written for: a member tapped $140 for a 10-pass at the
 * terminal on 24 November, it went unrecorded on the night, and it was added
 * on 1 December as cash. Filed that way the money is counted twice (Square's
 * own figure for the 24th, plus "cash" on the 1st), the order points at no
 * Square payment, so the reconciler keeps the 24th's tap as unmatched, and
 * the attendance says single session on the 24th and nothing tonight.
 *
 * This finds the tap in Square (that night, that amount, on the reader, not
 * already claimed by an order), then in one transaction:
 *   - files the order as a Square card payment at the time of the tap,
 *     against that night's rehearsal, linked to the payment;
 *   - marks the member present on their pass at each --present rehearsal,
 *     changing an existing row or adding a missing one;
 *   - logs it in the member's activity log.
 * Their balance is not touched: it is printed before and after to prove it.
 *
 * Member, order and session ids only — the Actions log is public.
 */
import mysql from "mysql2/promise";
import { getSquarePaymentsBetween } from "../square";

const arg = (k: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3);
const APPLY = process.argv.includes("--apply");
const USER = Number(arg("user"));
const ORDER = Number(arg("order"));
const NIGHT = arg("night") ?? "";
const PRESENT = (arg("present") ?? "").split(",").filter(Boolean);
const PAYMENT = arg("payment");

const ymd = /^\d{4}-\d{2}-\d{2}$/;

async function main() {
  if (!USER || !ORDER || !ymd.test(NIGHT) || PRESENT.some((d) => !ymd.test(d))) {
    throw new Error("Pass --user=ID --order=ID --night=YYYY-MM-DD [--present=YYYY-MM-DD,…] [--payment=ID]");
  }
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set.");
  const conn = await mysql.createConnection(url);
  const q = async <T = any>(sql: string, p: unknown[] = []): Promise<T> => (await conn.query(sql, p))[0] as T;
  console.log(APPLY ? "RE-FILING — changes will be written.\n" : "PREVIEW — nothing is written. Re-run with apply ticked.\n");

  const [order] = await q<any[]>(
    "SELECT id, userId, amountCents, status, paymentMethod, paymentChannel, sessionId, stripeSessionId, passId FROM pass_orders WHERE id = ?",
    [ORDER],
  );
  if (!order || order.userId !== USER) throw new Error(`Order #${ORDER} is not member #${USER}'s.`);
  if (order.status !== "paid") throw new Error(`Order #${ORDER} is ${order.status}, not paid.`);
  console.log(
    `Order #${order.id}: $${(order.amountCents / 100).toFixed(2)}, filed as ${order.paymentMethod}/${order.paymentChannel ?? "-"}` +
    ` against session #${order.sessionId ?? "none"}, Square payment ${order.stripeSessionId ? "linked" : "not linked"}.`,
  );

  // The rehearsals, by Brisbane date.
  const sessionOn = async (d: string) => {
    const rows = await q<any[]>(
      "SELECT id FROM sessions WHERE DATE(DATE_ADD(sessionDate, INTERVAL 10 HOUR)) = ? ORDER BY sessionDate", [d],
    );
    if (rows.length !== 1) throw new Error(`Expected one rehearsal on ${d}, found ${rows.length}.`);
    return rows[0].id as number;
  };
  const nightSession = await sessionOn(NIGHT);

  // The tap, from Square: that Brisbane day, that amount, on the reader.
  const begin = new Date(`${NIGHT}T00:00:00+10:00`).toISOString();
  const end = new Date(`${NIGHT}T23:59:59+10:00`).toISOString();
  const taps = (await getSquarePaymentsBetween(begin, end)).filter(
    (p) => p.status === "COMPLETED" && p.amountCents === order.amountCents &&
      ["CONTACTLESS", "EMV", "SWIPED"].includes(p.entryMethod ?? ""),
  );
  const claimed = new Set(
    (await q<any[]>(
      "SELECT stripeSessionId AS a, paymentSessionId AS b FROM pass_orders WHERE id <> ? AND (stripeSessionId IN (?) OR paymentSessionId IN (?))",
      [ORDER, taps.map((t) => t.id).concat("-"), taps.map((t) => t.id).concat("-")],
    )).flatMap((r) => [r.a, r.b]),
  );
  const free = taps.filter((t) => !claimed.has(t.id) && (!PAYMENT || t.id === PAYMENT));
  const when = (iso: string) =>
    new Date(iso).toLocaleTimeString("en-AU", { timeZone: "Australia/Brisbane", hour: "numeric", minute: "2-digit" });
  console.log(`Square on ${NIGHT}: ${taps.length} reader payment(s) of that amount, ${free.length} not already claimed by an order.`);
  for (const t of taps) console.log(`  ${when(t.createdAt)}  ${t.cardBrand ?? "card"}  ${claimed.has(t.id) ? "claimed" : "free"}  ${t.id}`);
  if (free.length !== 1) {
    throw new Error(free.length ? "More than one could be it: re-run with --payment=ID." : "No unclaimed tap of that amount that night.");
  }
  const tap = free[0];

  const balance = async () =>
    Number((await q<any[]>("SELECT COALESCE(SUM(remainingSessions),0) AS s FROM passes WHERE userId = ? AND active = 1", [USER]))[0].s);
  const before = await balance();

  await conn.beginTransaction();
  try {
    await q(
      `UPDATE pass_orders SET paymentMethod = 'square', paymentChannel = 'card', sessionId = ?, stripeSessionId = ?,
              createdAt = ?, notes = CONCAT(COALESCE(notes, ''), CASE WHEN COALESCE(notes, '') = '' THEN '' ELSE ' · ' END, ?)
        WHERE id = ?`,
      [nightSession, tap.id, new Date(tap.createdAt), `Card tap at the terminal ${NIGHT} ${when(tap.createdAt)}; first recorded later as cash, re-filed`, ORDER],
    );
    console.log(`\nOrder #${ORDER} → Square card payment at ${when(tap.createdAt)} on ${NIGHT}, against session #${nightSession}, linked to the tap.`);

    for (const d of PRESENT) {
      const sid = await sessionOn(d);
      const [row] = await q<any[]>("SELECT id, attended, sessionType FROM attendance WHERE sessionId = ? AND userId = ?", [sid, USER]);
      if (row) {
        await q("UPDATE attendance SET attended = 1, sessionType = 'pass', passUsed = 1 WHERE id = ?", [row.id]);
        console.log(`${d} (session #${sid}): ${row.attended ? `present (${row.sessionType})` : "absent"} → present (pass).`);
      } else {
        await q("INSERT INTO attendance (sessionId, userId, attended, passUsed, sessionType) VALUES (?, ?, 1, 1, 'pass')", [sid, USER]);
        console.log(`${d} (session #${sid}): no row → present (pass).`);
      }
    }

    const after = await balance();
    if (after !== before) throw new Error(`Balance moved ${before} → ${after}; stopping.`);
    await q(
      `INSERT INTO user_activity_log (userId, actorId, action, detail, balanceBefore, balanceAfter)
       VALUES (?, NULL, 'pass_adjusted', ?, ?, ?)`,
      [USER, `Records corrected: the 10-pass was a card tap at the terminal on ${NIGHT}, not cash; marked present on the pass at ${PRESENT.join(", ")}. Balance unchanged.`, before, after],
    );
    console.log(`Balance: ${before} before, ${after} after — unchanged.`);

    if (APPLY) { await conn.commit(); console.log("Written."); }
    else { await conn.rollback(); console.log("(preview — rolled back)"); }
  } catch (e) {
    await conn.rollback();
    throw e;
  }
  await conn.end();
}

main().catch((e) => { console.error(e.message ?? e); process.exit(1); });
