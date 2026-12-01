/**
 * Merge duplicate member rows into one.
 *
 *   --pairs=KEEP:MERGE[,KEEP:MERGE…]   member ids, from the duplicates audit
 *   --apply                            write it; without this, a preview
 *
 * For each pair, everything attached to MERGE moves to KEEP and the MERGE
 * row is deleted:
 *
 *   - every column in every table that points at a member is repointed;
 *   - where both rows have the same thing (both marked at one rehearsal,
 *     both replied to one event, both in one group) the copy on MERGE is
 *     dropped rather than doubled — and a rehearsal MERGE was ticked at but
 *     KEEP was not stays ticked;
 *   - if KEEP ends up with more than one active pass, the balances are
 *     folded into its newest pass, so the sessions add up and the preflight
 *     stops warning;
 *   - details KEEP is missing (phone, address, birthday, allergens, voice
 *     part, photo, member-since) are filled in from MERGE;
 *   - MERGE's password-reset links and notifications are discarded, not
 *     moved: notifications are per-member copies of broadcasts, so moving
 *     them would give KEEP every one twice.
 *
 * All of a pair happens in one transaction. Without --apply it is rolled
 * back at the end, so the preview is exactly what --apply would do. A pair
 * whose MERGE is an admin is refused.
 *
 * Table and column names are backticked: `groups` is a reserved word.
 *
 * Member ids and counts only — the Actions log is public.
 */
import mysql from "mysql2/promise";

const APPLY = process.argv.includes("--apply");
const pairsArg = process.argv.find((a) => a.startsWith("--pairs="))?.slice(8) ?? "";
const PAIRS = pairsArg.split(",").filter(Boolean).map((p) => {
  const [k, m] = p.split(":").map((x) => Number(x.trim()));
  if (!Number.isInteger(k) || !Number.isInteger(m) || k === m) throw new Error(`Bad pair "${p}" — use KEEP:MERGE ids.`);
  return { keep: k, merge: m };
});

// Every column that points at a member, from drizzle/schema.ts.
const REFS: [string, string][] = [
  ["sessions", "createdBy"], ["attendance", "userId"], ["passes", "userId"], ["passes", "assignedBy"],
  ["notifications", "userId"], ["announcements", "authorId"], ["announcement_reads", "userId"],
  ["library_items", "uploadedBy"], ["pass_orders", "userId"], ["direct_messages", "fromUserId"],
  ["direct_messages", "toUserId"], ["events", "createdBy"], ["groups", "createdBy"],
  ["group_members", "userId"], ["group_members", "invitedBy"], ["group_messages", "fromUserId"],
  ["event_rsvps", "userId"], ["live_streams", "createdBy"], ["live_stream_access", "userId"],
  ["rehearsal_recording_access", "userId"], ["documents", "uploadedBy"], ["conversations", "createdBy"],
  ["conversation_participants", "userId"], ["conversation_messages", "fromUserId"],
  ["invite_tokens", "createdBy"], ["shop_products", "createdBy"], ["shop_orders", "userId"],
  ["push_subscriptions", "userId"], ["rehearsal_recordings", "uploadedBy"], ["gallery_posts", "userId"],
  ["gallery_reactions", "userId"], ["gallery_comments", "userId"], ["user_activity_log", "userId"],
  ["user_activity_log", "actorId"], ["email_campaigns", "createdBy"], ["email_campaign_recipients", "userId"],
  ["email_opt_outs", "userId"],
];
// Tables holding one row per member per something: a MERGE row whose
// something KEEP already has is a duplicate to drop, not to move.
const PAIRED: Record<string, string | null> = {
  event_rsvps: "eventId", group_members: "groupId", conversation_participants: "conversationId",
  announcement_reads: "announcementId", gallery_reactions: "postId", live_stream_access: "streamId",
  rehearsal_recording_access: "streamId", email_campaign_recipients: "campaignId",
  push_subscriptions: "endpoint", email_opt_outs: null,
};
const FILL = ["phone", "address", "dateOfBirth", "allergens", "voicePart", "avatarUrl", "memberSince", "singingExperience", "firstName", "lastName"];

async function main() {
  if (!PAIRS.length) throw new Error("Pass --pairs=KEEP:MERGE (member ids).");
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set.");
  const conn = await mysql.createConnection(url);
  const q = async <T = any>(sql: string, p: unknown[] = []): Promise<T> => (await conn.query(sql, p))[0] as T;
  const tables = new Set((await q<{ t: string }[]>(
    "SELECT table_name AS t FROM information_schema.tables WHERE table_schema = DATABASE()",
  )).map((r) => r.t));

  console.log(APPLY ? "MERGING — changes will be written.\n" : "PREVIEW — every change is rolled back at the end. Re-run with apply ticked to write.\n");

  for (const { keep, merge } of PAIRS) {
    const rows = await q<any[]>("SELECT id, role, status FROM users WHERE id IN (?)", [[keep, merge]]);
    const K = rows.find((r) => r.id === keep), M = rows.find((r) => r.id === merge);
    console.log(`#${merge} → #${keep}`);
    if (!K || !M) { console.log(`  skipped: ${!K ? `#${keep}` : `#${merge}`} does not exist.\n`); continue; }
    if (M.role === "admin") { console.log(`  refused: #${merge} is an admin. Remove admin from it first if this is really a duplicate.\n`); continue; }

    await conn.beginTransaction();
    try {
      const log: string[] = [];

      // Rehearsals both were marked at: keep one mark, ticked if either was.
      const both = await q<any[]>(
        `SELECT m.id AS mid, k.id AS kid, m.attended AS ma, k.attended AS ka, m.passUsed AS mp, m.sessionType AS mt
           FROM attendance m JOIN attendance k ON k.sessionId = m.sessionId AND k.userId = ?
          WHERE m.userId = ?`, [keep, merge],
      );
      for (const b of both) {
        if (b.ma && !b.ka) await q("UPDATE attendance SET attended = 1, passUsed = ?, sessionType = ? WHERE id = ?", [b.mp, b.mt, b.kid]);
        await q("DELETE FROM attendance WHERE id = ?", [b.mid]);
      }
      if (both.length) log.push(`attendance: ${both.length} rehearsal${both.length === 1 ? "" : "s"} marked on both, kept once`);

      for (const [table, other] of Object.entries(PAIRED)) {
        if (!tables.has(table)) continue;
        const r: any = other
          ? await q(`DELETE m FROM \`${table}\` m JOIN \`${table}\` k ON k.\`${other}\` = m.\`${other}\` AND k.userId = ? WHERE m.userId = ?`, [keep, merge])
          : await q(`DELETE FROM \`${table}\` WHERE userId = ? AND EXISTS (SELECT 1 FROM (SELECT userId FROM \`${table}\` WHERE userId = ?) x)`, [merge, keep]);
        if (r.affectedRows) log.push(`${table}: ${r.affectedRows} already on #${keep}, dropped`);
      }

      // Discarded, not moved: reset links belong to MERGE's address, and
      // notifications are each member's own copy of a broadcast, so moving
      // them would hand KEEP a second copy of everything it already has.
      for (const table of ["password_resets", "notifications"]) {
        if (!tables.has(table)) continue;
        const r: any = await q(`DELETE FROM \`${table}\` WHERE userId = ?`, [merge]);
        if (r.affectedRows) log.push(`${table}: ${r.affectedRows} discarded`);
      }

      for (const [table, col] of REFS) {
        if (!tables.has(table)) continue;
        try {
          const r: any = await q(`UPDATE \`${table}\` SET \`${col}\` = ? WHERE \`${col}\` = ?`, [keep, merge]);
          if (r.affectedRows) log.push(`${table}.${col}: ${r.affectedRows} moved`);
        } catch (e: any) {
          if (e?.code === "ER_BAD_FIELD_ERROR") continue; // column not on this database yet
          throw e;
        }
      }

      // Fold several active passes into the newest, so the balance is one number.
      const active = await q<any[]>(
        "SELECT id, remainingSessions AS r FROM passes WHERE userId = ? AND active = 1 ORDER BY assignedAt DESC, id DESC", [keep],
      );
      if (active.length > 1) {
        const [top, ...rest] = active;
        const extra = rest.reduce((s, p) => s + Number(p.r), 0);
        await q("UPDATE passes SET remainingSessions = remainingSessions + ?, totalSessions = totalSessions + ? WHERE id = ?", [extra, extra, top.id]);
        await q(
          `UPDATE passes SET remainingSessions = 0, active = 0,
                  notes = CONCAT(COALESCE(notes, ''), CASE WHEN COALESCE(notes, '') = '' THEN '' ELSE ' · ' END, ?)
            WHERE id IN (?)`,
          [`Folded into pass #${top.id} when member #${merge} was merged into #${keep}`, rest.map((p) => p.id)],
        );
        log.push(`passes: ${rest.length + 1} active passes folded into one holding ${Number(top.r) + extra} sessions`);
      }

      // Details KEEP is missing, from MERGE.
      const [ku] = await q<any[]>(`SELECT ${FILL.join(", ")} FROM users WHERE id = ?`, [keep]);
      const [mu] = await q<any[]>(`SELECT ${FILL.join(", ")} FROM users WHERE id = ?`, [merge]);
      const fill = FILL.filter((c) => (ku[c] === null || ku[c] === "") && mu[c] !== null && mu[c] !== "");
      if (fill.length) {
        await q(`UPDATE users SET ${fill.map((c) => `${c} = ?`).join(", ")} WHERE id = ?`, [...fill.map((c) => mu[c]), keep]);
        log.push(`details filled in on #${keep}: ${fill.join(", ")}`);
      }

      await q("DELETE FROM users WHERE id = ?", [merge]);
      log.push(`member #${merge} deleted`);

      const [after] = await q<any[]>(
        `SELECT (SELECT COUNT(*) FROM attendance WHERE userId = ? AND attended = 1) AS attended,
                (SELECT COALESCE(SUM(remainingSessions), 0) FROM passes WHERE userId = ? AND active = 1) AS sessions`,
        [keep, keep],
      );
      for (const l of log) console.log(`  ${l}`);
      console.log(`  #${keep} now: ${after.attended} rehearsals attended, ${after.sessions} sessions on active passes`);

      if (APPLY) { await conn.commit(); console.log("  written.\n"); }
      else { await conn.rollback(); console.log("  (preview — rolled back)\n"); }
    } catch (e) {
      await conn.rollback();
      console.log(`  failed, nothing changed for this pair: ${(e as Error).message}\n`);
      process.exitCode = 1;
    }
  }
  await conn.end();
}

main().catch((e) => { console.error(e.message ?? e); process.exit(1); });
