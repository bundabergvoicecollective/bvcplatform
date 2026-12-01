/**
 * Switch off a pass that was granted twice for one payment.
 *
 *   --passes=ID[,ID…]   pass ids (from memberlookup)
 *   --apply             write it; without this, a preview
 *
 * Built for the double grant fixed on 1 December 2026, where one online order
 * produced two passes a minute apart: one linked to the order, one linked to
 * nothing. This sets the unlinked one to 0 sessions and inactive, notes why on
 * the pass, and records it in the member's activity log.
 *
 * It refuses a pass that any order points at (that one was paid for), a pass
 * that has been drawn from (sessions used means it was not a spare), and a
 * pass whose member has no other active pass (it may be their only one).
 *
 * Member and pass ids only — the Actions log is public.
 */
import mysql from "mysql2/promise";

const APPLY = process.argv.includes("--apply");
const IDS = (process.argv.find((a) => a.startsWith("--passes="))?.slice(9) ?? "")
  .split(",").map((x) => Number(x.trim())).filter((n) => Number.isInteger(n) && n > 0);

async function main() {
  if (!IDS.length) throw new Error("Pass --passes=ID[,ID…] (pass ids).");
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set.");
  const conn = await mysql.createConnection(url);
  const q = async <T = any>(sql: string, p: unknown[] = []): Promise<T> => (await conn.query(sql, p))[0] as T;

  console.log(APPLY ? "VOIDING — changes will be written.\n" : "PREVIEW — nothing is written. Re-run with apply ticked.\n");

  for (const id of IDS) {
    const [p] = await q<any[]>("SELECT id, userId, totalSessions, remainingSessions, active FROM passes WHERE id = ?", [id]);
    if (!p) { console.log(`pass #${id}: does not exist — skipped`); continue; }
    const [linked] = await q<any[]>("SELECT COUNT(*) AS n FROM pass_orders WHERE passId = ?", [id]);
    const [others] = await q<any[]>(
      "SELECT COUNT(*) AS n, COALESCE(SUM(remainingSessions), 0) AS s FROM passes WHERE userId = ? AND active = 1 AND id <> ?",
      [p.userId, id],
    );
    const head = `pass #${id} (member #${p.userId}, ${p.remainingSessions}/${p.totalSessions} left, ${p.active ? "active" : "inactive"})`;
    if (Number(linked.n) > 0) { console.log(`${head}: an order points at it, so it was paid for — refused`); continue; }
    if (Number(p.remainingSessions) !== Number(p.totalSessions)) { console.log(`${head}: sessions have been used from it — refused`); continue; }
    if (Number(others.n) === 0) { console.log(`${head}: the member has no other active pass — refused`); continue; }
    if (!p.active) { console.log(`${head}: already inactive — nothing to do`); continue; }

    const before = Number(others.s) + Number(p.remainingSessions);
    const after = Number(others.s);
    console.log(`${head}: would set to 0, inactive. Member's balance ${before} → ${after}.`);
    if (!APPLY) continue;

    await conn.beginTransaction();
    try {
      await q(
        `UPDATE passes SET remainingSessions = 0, active = 0,
                notes = CONCAT(COALESCE(notes, ''), CASE WHEN COALESCE(notes, '') = '' THEN '' ELSE ' · ' END, ?)
          WHERE id = ?`,
        ["Voided: granted twice for one online payment (double-grant bug fixed 1 Dec 2026)", id],
      );
      await q(
        `INSERT INTO user_activity_log (userId, actorId, action, detail, balanceBefore, balanceAfter)
         VALUES (?, NULL, 'pass_adjusted', ?, ?, ?)`,
        [p.userId, `Removed a duplicate pass (#${id}, ${p.remainingSessions} sessions) created twice for one online payment. Balance: ${before} → ${after}.`, before, after],
      );
      await conn.commit();
      console.log("  written.");
    } catch (e) {
      await conn.rollback();
      console.log(`  failed, nothing changed: ${(e as Error).message}`);
      process.exitCode = 1;
    }
  }
  await conn.end();
}

main().catch((e) => { console.error(e.message ?? e); process.exit(1); });
