/**
 * Trace the member-days the pass-drift audit reports as "more taken than
 * attendance accounts for", one by one. Read-only.
 *
 * passDriftAudit.ts matches deductions to attendance by the day the mark was
 * last SAVED (markedAt), not by the rehearsal it belongs to. A mark switched
 * to complimentary, edited a week later, or saved against a rehearsal on
 * another day therefore looks like a session taken with no attendance. This
 * shows, for each flagged day, every balance change logged that day beside
 * the attendance row for that day's rehearsal, so each one can be told apart:
 *
 *   OK        the sessions taken are balanced by restores, or by a pass mark
 *             on that night's rehearsal saved on another day;
 *   CHECK     sessions were taken and the member's mark that night is not
 *             a pass mark (complimentary, single, absent or missing).
 *
 * Ids, dates, actions and balances only: the log entries' text names no one,
 * and the Actions log is public.
 *
 * Usage: DATABASE_URL=… tsx scripts/deductionTrace.ts [--since=2026-10-13]
 */
import mysql from "mysql2/promise";

const SINCE = process.argv.find((a) => a.startsWith("--since="))?.slice(8) ?? "2026-10-13";
const bris = (col: string) => `DATE_FORMAT(DATE_ADD(${col}, INTERVAL 10 HOUR), '%Y-%m-%d')`;

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set.");
  const conn = await mysql.createConnection(url);
  const q = async <T = any>(sql: string, p: unknown[] = []): Promise<T> => (await conn.query(sql, p))[0] as T;

  // The same selection as passDriftAudit's second list.
  const flagged = await q<{ userId: number; day: string; taken: number; marks: number }[]>(
    `SELECT l.userId AS userId, ${bris("l.createdAt")} AS day,
            SUM(l.balanceBefore - l.balanceAfter) AS taken,
            (SELECT count(*) FROM attendance a
              WHERE a.userId = l.userId AND a.attended = 1 AND a.passUsed = 1
                AND ${bris("a.markedAt")} = ${bris("l.createdAt")}) AS marks
       FROM user_activity_log l
      WHERE l.action IN ('attendance_marked', 'attendance_unmarked', 'pass_restored', 'pass_deducted')
        AND l.balanceBefore IS NOT NULL AND l.balanceAfter IS NOT NULL
        AND l.createdAt >= ?
      GROUP BY l.userId, day
     HAVING taken > marks
      ORDER BY day, l.userId`,
    [`${SINCE} 00:00:00`],
  );
  console.log(`${flagged.length} member-day(s) flagged since ${SINCE}.\n`);

  const verdicts: Record<string, number> = {};
  for (const f of flagged) {
    const log = await q<any[]>(
      `SELECT DATE_FORMAT(DATE_ADD(createdAt, INTERVAL 10 HOUR), '%H:%i') AS t, action, actorId,
              balanceBefore AS b, balanceAfter AS a, detail
         FROM user_activity_log
        WHERE userId = ? AND ${bris("createdAt")} = ? AND balanceBefore IS NOT NULL
        ORDER BY createdAt, id`,
      [f.userId, f.day],
    );
    // The rehearsal held that Brisbane day, and this member's row for it.
    const night = await q<any[]>(
      `SELECT s.id AS sid, a.attended, a.passUsed, a.sessionType, ${bris("a.markedAt")} AS savedOn
         FROM sessions s
         LEFT JOIN attendance a ON a.sessionId = s.id AND a.userId = ?
        WHERE ${bris("s.sessionDate")} = ?`,
      [f.userId, f.day],
    );
    const sessionsTaken = log.reduce((n, e) => n + (Number(e.b) - Number(e.a)), 0);
    const row = night[0];
    const passMarkThatNight = !!row && row.attended && row.passUsed;
    const verdict =
      sessionsTaken <= 0 ? "OK — the day nets to nothing taken"
      : passMarkThatNight ? `OK — present on a pass that night (mark last saved ${row.savedOn})`
      : `CHECK — ${sessionsTaken} session(s) taken; that night's mark is ${
          !row ? "no rehearsal that day"
          : row.attended == null ? "missing (no row)"
          : !row.attended ? "absent"
          : `${row.sessionType}, no pass used`}`;
    verdicts[verdict.split(" — ")[0]] = (verdicts[verdict.split(" — ")[0]] ?? 0) + 1;

    console.log(`user #${f.userId}  ${f.day}   ${verdict}`);
    for (const e of log) {
      console.log(`    ${e.t}  ${String(e.action).padEnd(20)} ${e.b} → ${e.a}   by #${e.actorId ?? "-"}   ${String(e.detail ?? "").slice(0, 90)}`);
    }
    if (!night.length) console.log("    (no rehearsal held that day)");
    // For one still in doubt: was the session handed back on a later day?
    if (verdict.startsWith("CHECK")) {
      const later = await q<any[]>(
        `SELECT ${bris("createdAt")} AS d, DATE_FORMAT(DATE_ADD(createdAt, INTERVAL 10 HOUR), '%H:%i') AS t,
                action, balanceBefore AS b, balanceAfter AS a, detail
           FROM user_activity_log
          WHERE userId = ? AND balanceBefore IS NOT NULL AND balanceAfter > balanceBefore
            AND createdAt > DATE_ADD(?, INTERVAL 14 HOUR) AND createdAt < DATE_ADD(?, INTERVAL 22 DAY)
          ORDER BY createdAt`,
        [f.userId, f.day, f.day],
      );
      if (!later.length) console.log("    nothing given back in the 3 weeks after");
      for (const e of later) console.log(`    later: ${e.d} ${e.t}  ${String(e.action).padEnd(20)} ${e.b} → ${e.a}   ${String(e.detail ?? "").slice(0, 80)}`);
      const nowBal = await q<any[]>("SELECT COALESCE(SUM(remainingSessions),0) AS s FROM passes WHERE userId = ? AND active = 1", [f.userId]);
      console.log(`    balance now: ${nowBal[0].s}`);
    }
    console.log("");
  }
  console.log("Summary:", Object.entries(verdicts).map(([k, v]) => `${k} ${v}`).join(", ") || "nothing flagged");
  await conn.end();
}

main().catch((e) => { console.error(e); process.exit(1); });
