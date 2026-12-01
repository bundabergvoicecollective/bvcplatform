/**
 * Duplicate members — report only.
 *
 * Finds member rows that are probably the same person: the same email
 * (ignoring case, and for Gmail the dots and +tags Google ignores too), the
 * same full name, or the same phone number (+61 and 0 treated alike). Rows
 * linked by any of those are grouped, so a person who signed up twice with
 * different addresses but the same phone still shows as one group.
 *
 * For each row it shows what hangs off it — attendance, passes, payments,
 * messages, RSVPs — and suggests which to keep: the one they can sign in
 * to (a password, the latest sign-in), then the one with most history.
 * Nothing is changed. Merging is a separate, deliberate step.
 *
 * Member ids, initials, masked addresses and the last three phone digits
 * only — the Actions log is public.
 *
 * Usage: DATABASE_URL=... tsx scripts/duplicateMembers.ts
 */
import mysql from "mysql2/promise";

type U = {
  id: number; firstName: string | null; lastName: string | null; name: string | null;
  email: string | null; phone: string | null; status: string; role: string;
  hasPassword: number; createdAt: Date; lastSignedIn: Date | null;
};

const mask = (a: string | null) => {
  if (!a) return "(no email)";
  const at = a.lastIndexOf("@");
  if (at < 1) return "(malformed)";
  const l = a.slice(0, at);
  return `${l[0]}${"*".repeat(Math.max(1, Math.min(l.length - 2, 6)))}${l.length > 1 ? l.at(-1) : ""}${a.slice(at)}`;
};
const initials = (u: U) =>
  ([u.firstName, u.lastName].filter(Boolean).join(" ") || u.name || "?")
    .split(/\s+/).map((w) => w[0]?.toUpperCase() ?? "").join("");
const day = (d: Date | null) => (d ? new Date(d).toISOString().slice(0, 10) : "never");

const emailKey = (e: string | null) => {
  if (!e) return null;
  let [local, domain] = e.trim().toLowerCase().split("@");
  if (!local || !domain) return null;
  if (domain === "googlemail.com") domain = "gmail.com";
  if (domain === "gmail.com") local = local.split("+")[0].replace(/\./g, "");
  return `${local}@${domain}`;
};
const nameKey = (u: U) => {
  const n = ([u.firstName, u.lastName].filter(Boolean).join(" ") || u.name || "")
    .toLowerCase().replace(/[^a-z\s'-]/g, "").replace(/\s+/g, " ").trim();
  return n.includes(" ") ? n : null; // a lone first name is too common to match on
};
const phoneKey = (p: string | null) => {
  if (!p) return null;
  let d = p.replace(/\D/g, "");
  if (d.startsWith("61") && d.length === 11) d = "0" + d.slice(2);
  return d.length >= 8 ? d : null;
};

// Every table that points at a member, and what to call it in the report.
const LINKS: [string, string, string][] = [
  ["attendance", "userId", "attended"],
  ["passes", "userId", "passes"],
  ["pass_orders", "userId", "orders"],
  ["direct_messages", "fromUserId", "dms"],
  ["conversation_messages", "fromUserId", "chat"],
  ["group_members", "userId", "groups"],
  ["event_rsvps", "userId", "rsvps"],
  ["gallery_posts", "userId", "photos"],
  ["push_subscriptions", "userId", "devices"],
  ["user_activity_log", "userId", "log"],
];

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set.");
  const conn = await mysql.createConnection(url);
  const q = async <T>(sql: string, p: unknown[] = []): Promise<T> => (await conn.query(sql, p))[0] as T;

  const users = await q<U[]>(
    `SELECT id, firstName, lastName, name, email, phone, status, role,
            (passwordHash IS NOT NULL AND passwordHash <> '') AS hasPassword, createdAt, lastSignedIn
       FROM users`,
  );
  console.log(`Checked ${users.length} member rows (every status, pending and denied included).\n`);

  // Union-find over shared keys.
  const parent = new Map<number, number>(users.map((u) => [u.id, u.id]));
  const find = (x: number): number => (parent.get(x) === x ? x : (parent.set(x, find(parent.get(x)!)), parent.get(x)!));
  const why = new Map<string, Set<string>>();
  const seen = new Map<string, number>();
  for (const u of users) {
    for (const [kind, key] of [["email", emailKey(u.email)], ["name", nameKey(u)], ["phone", phoneKey(u.phone)]] as const) {
      if (!key) continue;
      const k = `${kind}:${key}`;
      const other = seen.get(k);
      if (other === undefined) { seen.set(k, u.id); continue; }
      const a = find(u.id), b = find(other);
      if (a !== b) parent.set(a, b);
      const pair = [Math.min(u.id, other), Math.max(u.id, other)].join("-");
      if (!why.has(pair)) why.set(pair, new Set());
      why.get(pair)!.add(kind);
    }
  }
  const groups = new Map<number, U[]>();
  for (const u of users) {
    const r = find(u.id);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r)!.push(u);
  }
  const dupes = [...groups.values()].filter((g) => g.length > 1);
  if (!dupes.length) {
    console.log("No duplicates: no two member rows share an email, a full name or a phone number.");
    await conn.end();
    return;
  }

  const ids = dupes.flat().map((u) => u.id);
  const counts = new Map<string, number>();
  for (const [table, col, label] of LINKS) {
    try {
      const rows = await q<{ uid: number; n: number }[]>(
        `SELECT ${col} AS uid, COUNT(*) AS n FROM ${table}
          WHERE ${col} IN (?) ${table === "attendance" ? "AND attended = 1" : ""} GROUP BY ${col}`,
        [ids],
      );
      for (const r of rows) counts.set(`${r.uid}:${label}`, Number(r.n));
    } catch {
      /* table not there yet on this database: nothing to count */
    }
  }
  const balances = await q<{ uid: number; left: number }[]>(
    `SELECT userId AS uid, COALESCE(SUM(remainingSessions), 0) AS \`left\` FROM passes
      WHERE userId IN (?) AND active = 1 GROUP BY userId`, [ids],
  );
  const left = new Map(balances.map((b) => [b.uid, Number(b.left)]));

  const score = (u: U) =>
    (u.hasPassword ? 1e12 : 0) + (u.lastSignedIn ? new Date(u.lastSignedIn).getTime() / 1e3 : 0) / 1e3 +
    (counts.get(`${u.id}:attended`) ?? 0) * 1e6 + (u.status === "active" ? 1e11 : 0);

  console.log(`${dupes.length} group${dupes.length === 1 ? "" : "s"} of probable duplicates:\n`);
  dupes.forEach((g, i) => {
    g.sort((a, b) => score(b) - score(a));
    const reasons = new Set<string>();
    for (const a of g) for (const b of g) {
      const pair = [Math.min(a.id, b.id), Math.max(a.id, b.id)].join("-");
      why.get(pair)?.forEach((r) => reasons.add(r));
    }
    console.log(`Group ${i + 1} — ${initials(g[0])}, same ${[...reasons].join(" + ")}`);
    for (const u of g) {
      const linked = LINKS.map(([, , l]) => [l, counts.get(`${u.id}:${l}`) ?? 0] as const)
        .filter(([, n]) => n > 0).map(([l, n]) => `${l} ${n}`).join(", ") || "nothing attached";
      console.log(
        `  #${String(u.id).padEnd(8)} ${u.status.padEnd(8)} ${u.role.padEnd(5)} ${mask(u.email).padEnd(28)}` +
        ` phone …${phoneKey(u.phone)?.slice(-3) ?? "---"}  joined ${day(u.createdAt)}  signed in ${day(u.lastSignedIn)}` +
        `  ${u.hasPassword ? "password set" : "no password"}`,
      );
      console.log(`             ${linked}${left.has(u.id) ? `  ·  ${left.get(u.id)} sessions on active passes` : ""}`);
    }
    console.log(`  Suggest keeping #${g[0].id}; merge ${g.slice(1).map((u) => `#${u.id}`).join(", ")} into it.\n`);
  });
  console.log("Nothing was changed. Check each group before merging: a shared name can be two different people.");
  await conn.end();
}

main().catch((e) => { console.error(e); process.exit(1); });
