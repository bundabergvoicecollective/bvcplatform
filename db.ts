import { and, desc, eq, gt, inArray, isNull, ne, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/mysql2";
import {
  InsertUser,
  announcementReads,
  announcements,
  attendance,
  directMessages,
  eventRsvps,
  events,
  groupMembers,
  groupMessages,
  groups,
  conversations,
  conversationParticipants,
  conversationMessages,
  inviteTokens,
  libraryItems,
  liveStreamAccess,
  liveStreams,
  notifications,
  passOrders,
  passes,
  documents,
  sessions,
  users,
  shopProducts,
  shopProductVariants,
  shopOrders,
  shopOrderItems,
  rehearsalRecordings,
  rehearsalRecordingAccess,
  galleryPosts,
  galleryReactions,
  galleryComments,
  galleryMedia,
  userActivityLog,
  emailCampaigns,
  emailCampaignRecipients,
  emailOptOuts,
} from "./drizzle/schema";
import { ENV } from "./_core/env";
import { calculateSessionAttendanceStats, type AttendanceCategory } from "./attendanceStats";

// Synchronous singleton initialised at module load (DATABASE_URL must be set before import)
function createDb() {
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL environment variable is not set");
  }
  return drizzle(process.env.DATABASE_URL);
}

export const db = createDb();

/** @deprecated use the `db` named export directly */
export async function getDb() {
  return db;
}

/**
 * Matches a member by email address, ignoring case and surrounding whitespace.
 *
 * Every write normalises the address before storing it, but the rows imported
 * from Manus were not written by this code, and an address stored as
 * "Mclucas.Andy@gmail.com" or with a stray leading space does not equal the
 * lowercased, trimmed value a sign-in form produces. An exact comparison then
 * fails in three places at once: the member cannot sign in, cannot get a reset
 * link, and — worst — the duplicate checks in registration and admin
 * member-creation miss them, so a second account gets made on the same real
 * address with their pass and attendance history stranded on the first.
 *
 * Whether the collation makes the comparison case sensitive depends on the
 * server (TiDB and MySQL differ on the default), which is exactly why this does
 * not rely on it. Addresses are case-insensitive in practice regardless, so
 * normalising both sides is the correct comparison either way, and it handles
 * the whitespace case that no collation would.
 *
 * There is no index on users.email, so nothing is lost by wrapping the column.
 */
export function sameEmail(value: string) {
  return sql`lower(trim(${users.email})) = ${value.toLowerCase().trim()}`;
}

// ─── Activity Log ────────────────────────────────────────────────────────────

/**
 * Write an audit log entry for a member's account.
 * Fire-and-forget — errors are caught and logged, never thrown.
 */
export async function logActivity(data: {
  userId: number;
  actorId?: number | null;
  action: "attendance_marked" | "attendance_unmarked" | "pass_purchased" | "pass_credited" | "pass_deducted" | "pass_adjusted" | "comp_granted" | "cash_payment" | "pass_restored" | "pass_expired" | "pass_online_purchase" | "pass_manual_activated" | "role_changed" | "member_deleted" | "member_created" | "receipt_resent";
  detail?: string;
  balanceBefore?: number | null;
  balanceAfter?: number | null;
}) {
  try {
    if (!db) return;
    await db.insert(userActivityLog).values({
      userId: data.userId,
      actorId: data.actorId ?? null,
      action: data.action,
      detail: data.detail ?? null,
      balanceBefore: data.balanceBefore ?? null,
      balanceAfter: data.balanceAfter ?? null,
    });
  } catch (err) {
    console.error("[logActivity] failed:", err);
  }
}

export async function getActivityLogForUser(userId: number) {
  if (!db) return [];
  return db
    .select({
      id: userActivityLog.id,
      userId: userActivityLog.userId,
      actorId: userActivityLog.actorId,
      action: userActivityLog.action,
      detail: userActivityLog.detail,
      balanceBefore: userActivityLog.balanceBefore,
      balanceAfter: userActivityLog.balanceAfter,
      createdAt: userActivityLog.createdAt,
      actorName: users.name,
      actorFirstName: users.firstName,
      actorLastName: users.lastName,
    })
    .from(userActivityLog)
    .leftJoin(users, eq(userActivityLog.actorId, users.id))
    .where(eq(userActivityLog.userId, userId))
    .orderBy(desc(userActivityLog.createdAt))
    .limit(200);
}

export async function getGlobalActivityLog(limit = 500) {
  if (!db) return [];
  // alias tables for subject vs actor joins
  const subjectUsers = users;
  const actorAlias = {
    name: users.name,
    firstName: users.firstName,
    lastName: users.lastName,
  };
  // We need two joins: one for the subject user, one for the actor user.
  // Drizzle doesn't support aliased joins easily, so we do a raw-ish approach:
  // fetch log + subject info, then fetch actor info separately in JS.
  const rows = await db
    .select({
      id: userActivityLog.id,
      userId: userActivityLog.userId,
      actorId: userActivityLog.actorId,
      action: userActivityLog.action,
      detail: userActivityLog.detail,
      balanceBefore: userActivityLog.balanceBefore,
      balanceAfter: userActivityLog.balanceAfter,
      createdAt: userActivityLog.createdAt,
      subjectName: users.name,
      subjectFirstName: users.firstName,
      subjectLastName: users.lastName,
    })
    .from(userActivityLog)
    .leftJoin(users, eq(userActivityLog.userId, users.id))
    .orderBy(desc(userActivityLog.createdAt))
    .limit(limit);
  return rows;
}

// ─── Users ────────────────────────────────────────────────────────────────────

export async function upsertUser(user: InsertUser): Promise<void> {
  if (!user.openId) throw new Error("User openId is required for upsert");
  if (!db) return;

  const values: InsertUser = { openId: user.openId };
  const updateSet: Record<string, unknown> = {};

  const textFields = ["name", "email", "loginMethod"] as const;
  type TextField = (typeof textFields)[number];
  const assignNullable = (field: TextField) => {
    const value = user[field];
    if (value === undefined) return;
    const normalized = value ?? null;
    values[field] = normalized;
    updateSet[field] = normalized;
  };
  textFields.forEach(assignNullable);

  if (user.lastSignedIn !== undefined) {
    values.lastSignedIn = user.lastSignedIn;
    updateSet.lastSignedIn = user.lastSignedIn;
  }
  if (user.role !== undefined) {
    values.role = user.role;
    updateSet.role = user.role;
  } else if (user.openId === ENV.ownerOpenId) {
    // Only set admin role on the INSERT path (new user), never overwrite on UPDATE.
    // This prevents the owner's openId from re-promoting a manually demoted account.
    values.role = "admin";
    // Intentionally NOT added to updateSet — existing rows keep their current role.
  }

  if (!values.lastSignedIn) values.lastSignedIn = new Date();
  if (Object.keys(updateSet).length === 0) updateSet.lastSignedIn = new Date();

  await db.insert(users).values(values).onDuplicateKeyUpdate({ set: updateSet });
}

export async function updateLastSignedIn(openId: string, lastSignedIn: Date): Promise<void> {
  if (!db) return;
  await db.update(users).set({ lastSignedIn }).where(eq(users.openId, openId));
}

export async function getUserByOpenId(openId: string) {
  if (!db) return undefined;
  const result = await db.select().from(users).where(eq(users.openId, openId)).limit(1);
  return result.length > 0 ? result[0] : undefined;
}

export async function getAllMembers() {
  if (!db) return [];
  // Exclude pending and denied users — only show active (approved) members
  // Left-join the active pass so we can show remainingSessions in the admin table
  const joined = await db
    .select({
      id: users.id,
      name: users.name,
      email: users.email,
      role: users.role,
      firstName: users.firstName,
      lastName: users.lastName,
      phone: users.phone,
      address: users.address,
      dateOfBirth: users.dateOfBirth,
      allergens: users.allergens,
      avatarUrl: users.avatarUrl,
      memberSince: users.memberSince,
      createdAt: users.createdAt,
      voicePart: users.voicePart,
      singingExperience: users.singingExperience,
      status: users.status,
      remainingSessions: passes.remainingSessions,
      totalSessions: passes.totalSessions,
    })
    .from(users)
    .leftJoin(passes, and(eq(passes.userId, users.id), eq(passes.active, true)))
    .where(and(ne(users.status, "pending"), ne(users.status, "denied")))
    .orderBy(users.firstName, users.lastName, users.name);

  // One row per member. The join yields a row per *active pass*, so a member
  // holding two active passes came back twice — and with both rows sharing an
  // id, React kept stale copies on screen as the search box filtered the list,
  // which is how one member ended up shown seven times. Their balance is what
  // they hold across all active passes; check-in draws from the newest until it
  // runs out, then the next.
  const byId = new Map<number, (typeof joined)[number]>();
  for (const row of joined) {
    const seen = byId.get(row.id);
    if (!seen) {
      byId.set(row.id, { ...row });
    } else if (row.remainingSessions !== null) {
      seen.remainingSessions = (seen.remainingSessions ?? 0) + row.remainingSessions;
      seen.totalSessions = (seen.totalSessions ?? 0) + (row.totalSessions ?? 0);
    }
  }
  const rows = Array.from(byId.values());

  // An exhausted pass is set inactive when its balance reaches zero. Hydrate those
  // members with their latest exhausted balance so the Members page and dashboard
  // consistently display 0 rather than an empty pass value. Members who later
  // receive an active pass continue to use that active pass instead.
  const memberIdsWithoutActivePass = rows
    .filter((row) => row.remainingSessions === null)
    .map((row) => row.id);
  const latestExhaustedPasses = memberIdsWithoutActivePass.length > 0
    ? await db
        .select({
          userId: passes.userId,
          totalSessions: passes.totalSessions,
          remainingSessions: passes.remainingSessions,
          assignedAt: passes.assignedAt,
          id: passes.id,
        })
        .from(passes)
        .where(
          and(
            inArray(passes.userId, memberIdsWithoutActivePass),
            eq(passes.remainingSessions, 0)
          )
        )
        .orderBy(desc(passes.assignedAt), desc(passes.id))
    : [];
  const exhaustedPassByUser = new Map<number, { totalSessions: number; remainingSessions: number }>();
  for (const pass of latestExhaustedPasses) {
    if (!exhaustedPassByUser.has(pass.userId)) {
      exhaustedPassByUser.set(pass.userId, {
        totalSessions: pass.totalSessions,
        remainingSessions: pass.remainingSessions,
      });
    }
  }
  const rowsWithCurrentBalance = rows.map((row) => {
    const exhaustedPass = exhaustedPassByUser.get(row.id);
    return exhaustedPass
      ? { ...row, totalSessions: exhaustedPass.totalSessions, remainingSessions: exhaustedPass.remainingSessions }
      : row;
  });

  // Fetch attendance counts and live stream access counts in two efficient queries
  const memberIds = rows.map((r) => r.id);
  if (memberIds.length === 0) return rows.map((r) => ({ ...r, sessionsAttended: 0 }));

  const attendanceCounts = await db
    .select({ userId: attendance.userId, count: sql<number>`COUNT(*)` })
    .from(attendance)
    .where(and(eq(attendance.attended, true), sql`${attendance.userId} IN (${sql.join(memberIds.map((id) => sql`${id}`), sql`, `)})`))  
    .groupBy(attendance.userId);

  const streamCounts = await db
    .select({ userId: liveStreamAccess.userId, count: sql<number>`COUNT(*)` })
    .from(liveStreamAccess)
    .where(sql`${liveStreamAccess.userId} IN (${sql.join(memberIds.map((id) => sql`${id}`), sql`, `)})`)
    .groupBy(liveStreamAccess.userId);

  const attendanceMap = new Map(attendanceCounts.map((r) => [r.userId, Number(r.count)]));
  const streamMap = new Map(streamCounts.map((r) => [r.userId, Number(r.count)]));

  return rowsWithCurrentBalance.map((r) => ({
    ...r,
    sessionsAttended: (attendanceMap.get(r.id) ?? 0) + (streamMap.get(r.id) ?? 0),
  }));
}

/**
 * Most Attended: members ranked by sessions attended, plus the caller's own
 * count and place. Ties share a place (two people on 31 are both 2nd, and the
 * next is 4th). The top `limit` places are returned, so a tie at the bottom
 * shows everyone in it rather than picking one at random.
 *
 * The count is the Members page's "Sessions Attended" exactly — rehearsals
 * ticked present plus live streams joined — so the two pages never disagree.
 * An earlier version counted rehearsals only and put people in a different
 * order from the Members table.
 *
 * Admins are left off the list: they run the rehearsals rather than attend
 * them, and their counts were sitting at the top. They still see their own
 * count and badges.
 */
export async function getAttendanceLeaderboard(viewerId: number, limit = 10) {
  if (!db) return { top: [], me: { count: 0, rank: null as number | null } };
  const [people, ticked, streamed] = await Promise.all([
    db
      .select({
        id: users.id,
        firstName: users.firstName,
        lastName: users.lastName,
        name: users.name,
        avatarUrl: users.avatarUrl,
        role: users.role,
      })
      .from(users)
      .where(and(ne(users.status, "pending"), ne(users.status, "denied"))),
    db
      .select({ userId: attendance.userId, count: sql<number>`COUNT(*)` })
      .from(attendance)
      .where(eq(attendance.attended, true))
      .groupBy(attendance.userId),
    db
      .select({ userId: liveStreamAccess.userId, count: sql<number>`COUNT(*)` })
      .from(liveStreamAccess)
      .groupBy(liveStreamAccess.userId),
  ]);
  const counts = new Map<number, number>();
  for (const r of [...ticked, ...streamed]) counts.set(r.userId, (counts.get(r.userId) ?? 0) + Number(r.count));

  const named = people.map((p) => ({
    id: p.id,
    name: [p.firstName, p.lastName].filter(Boolean).join(" ") || p.name || "Member",
    avatarUrl: p.avatarUrl,
    isAdmin: p.role === "admin",
    count: counts.get(p.id) ?? 0,
  }));
  const ordered = named
    .filter((p) => !p.isAdmin && p.count > 0)
    .sort((x, y) => y.count - x.count || x.name.localeCompare(y.name));

  let rank = 0;
  let prev = -1;
  const ranked = ordered.map((p, i) => {
    if (p.count !== prev) { rank = i + 1; prev = p.count; }
    return { id: p.id, name: p.name, avatarUrl: p.avatarUrl, count: p.count, rank, isMe: p.id === viewerId };
  });
  const mine = ranked.find((r) => r.id === viewerId);
  return {
    top: ranked.filter((r) => r.rank <= limit),
    me: {
      count: named.find((p) => p.id === viewerId)?.count ?? 0,
      rank: mine?.rank ?? null,
    },
  };
}

/** Returns id + name fields for use in DM member picker — no sensitive fields exposed */
export async function getMembersForDM(): Promise<{ id: number; name: string | null; firstName: string | null; lastName: string | null; email: string | null; avatarUrl: string | null }[]> {
  if (!db) return [];
  // Exclude pending and denied users from DM picker
  const rows = await db.select({ id: users.id, name: users.name, firstName: users.firstName, lastName: users.lastName, email: users.email, avatarUrl: users.avatarUrl }).from(users).where(and(ne(users.status, "pending"), ne(users.status, "denied"))).orderBy(users.firstName, users.lastName, users.name);
  return rows;
}

/** Returns all admin users for sending admin-targeted in-app notifications */
export async function getAdminUsers(): Promise<{ id: number; name: string | null; email: string | null }[]> {
  if (!db) return [];
  const rows = await db
    .select({ id: users.id, name: users.name, email: users.email })
    .from(users)
    .where(eq(users.role, "admin"));
  return rows;
}

export async function updateUserRole(userId: number, role: "user" | "admin") {
  if (!db) return;
  await db.update(users).set({ role }).where(eq(users.id, userId));
}

export async function updateUserStatus(userId: number, status: "pending" | "active" | "denied") {
  if (!db) return;
  await db.update(users).set({ status }).where(eq(users.id, userId));
}

export async function getPendingMembers() {
  if (!db) return [];
  return db.select().from(users).where(eq(users.status, "pending")).orderBy(users.createdAt);
}

export async function updateUserProfile(
  userId: number,
  data: Partial<{
    firstName: string;
    lastName: string;
    phone: string;
    address: string;
    dateOfBirth: string;
    allergens: string;
    name: string;
    avatarUrl: string;
    voicePart: "soprano1" | "soprano2" | "altoHigh" | "altoLow" | "tenor" | "bass";
    memberSince: string; // YYYY-MM
    singingExperience: "beginner" | "some_experience" | "intermediate" | "advanced" | "professional";
  }>
) {
  if (!db) throw new Error("DB unavailable");
  // Derive name from firstName + lastName if both provided
  const updates: Record<string, unknown> = { ...data };
  if (data.firstName !== undefined || data.lastName !== undefined) {
    const current = await db.select().from(users).where(eq(users.id, userId)).limit(1);
    const existing = current[0];
    const first = data.firstName ?? existing?.firstName ?? "";
    const last = data.lastName ?? existing?.lastName ?? "";
    updates.name = `${first} ${last}`.trim() || existing?.name || null;
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await db.update(users).set(updates as any).where(eq(users.id, userId));
  const result = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  return result[0];
}

// ─── Sessions ─────────────────────────────────────────────────────────────────

export async function createSession(data: {
  title: string;
  sessionDate: Date;
  notes?: string;
  createdBy: number;
}) {
  if (!db) throw new Error("DB unavailable");
  await db.insert(sessions).values(data);
  const result = await db
    .select()
    .from(sessions)
    .orderBy(desc(sessions.id))
    .limit(1);
  return result[0];
}

export async function listSessions() {
  if (!db) return [];
  return db.select().from(sessions).orderBy(desc(sessions.sessionDate));
}

export async function deleteSession(sessionId: number) {
  if (!db) return;
  await db.delete(attendance).where(eq(attendance.sessionId, sessionId));
  await db.delete(sessions).where(eq(sessions.id, sessionId));
}

// ─── Attendance ───────────────────────────────────────────────────────────────

export async function getAttendanceForSession(sessionId: number) {
  if (!db) return [];
  return db
    .select({
      id: attendance.id,
      sessionId: attendance.sessionId,
      userId: attendance.userId,
      attended: attendance.attended,
      passUsed: attendance.passUsed,
      sessionType: attendance.sessionType,
      markedAt: attendance.markedAt,
      userName: users.name,
      userFirstName: users.firstName,
      userLastName: users.lastName,
      userEmail: users.email,
      // What was taken at the door for THIS rehearsal, so the page can see a
      // single session that nobody has been charged for. Someone paying their
      // way one night at a time has no pass to deduct, so without this the
      // attendance is the only trace the money ever existed.
      paidCents: sql<number>`(
        SELECT COALESCE(SUM(o.amountCents), 0) FROM pass_orders o
         WHERE o.userId = ${attendance.userId}
           AND o.sessionId = ${sessionId}
           AND o.status = 'paid'
      )`,
    })
    .from(attendance)
    .leftJoin(users, eq(attendance.userId, users.id))
    .where(eq(attendance.sessionId, sessionId));
}

export async function getAttendanceForUser(userId: number) {
  if (!db) return [];
  return db
    .select({
      id: attendance.id,
      sessionId: attendance.sessionId,
      attended: attendance.attended,
      passUsed: attendance.passUsed,
      sessionType: attendance.sessionType,
      markedAt: attendance.markedAt,
      sessionTitle: sessions.title,
      sessionDate: sessions.sessionDate,
    })
    .from(attendance)
    .leftJoin(sessions, eq(attendance.sessionId, sessions.id))
    .where(and(eq(attendance.userId, userId), eq(attendance.attended, true)))
    .orderBy(desc(sessions.sessionDate));
}

export async function upsertAttendance(
  sessionId: number,
  userId: number,
  attended: boolean,
  passUsed: boolean,
  sessionType: "pass" | "single" | "complimentary" | "online" = "pass"
) {
  if (!db) throw new Error("DB unavailable");

  // Check if record exists
  const existing = await db
    .select()
    .from(attendance)
    .where(
      and(eq(attendance.sessionId, sessionId), eq(attendance.userId, userId))
    )
    .limit(1);

  if (existing.length > 0) {
    await db
      .update(attendance)
      .set({ attended, passUsed, sessionType, markedAt: new Date() })
      .where(
        and(eq(attendance.sessionId, sessionId), eq(attendance.userId, userId))
      );
    return existing[0];
  } else {
    await db.insert(attendance).values({
      sessionId,
      userId,
      attended,
      passUsed,
      sessionType,
      markedAt: new Date(),
    });
    const result = await db
      .select()
      .from(attendance)
      .where(
        and(eq(attendance.sessionId, sessionId), eq(attendance.userId, userId))
      )
      .limit(1);
    return result[0];
  }
}

/**
 * The attendance row and the pass movement, written together or not at all.
 *
 * These used to be two separate awaits in routers.ts: the row first, then the
 * balance. Anything failing between them — a dropped connection is the
 * realistic one — left the member recorded as present with the session still
 * in hand, and nothing anywhere said so. scripts/passDriftAudit.ts exists to
 * find that state; this exists so it cannot be created.
 *
 * The pass row is read FOR UPDATE. Two admins marking the same member at the
 * same moment would otherwise both read the same balance and both write it
 * minus one, costing the member a session that no attendance row accounts for.
 *
 * Notifications, emails and the activity log stay OUTSIDE this, deliberately:
 * a transaction holds a pooled connection, and an email provider having a slow
 * afternoon must not hold a database lock on somebody's pass.
 *
 * A restore falls back to the most recently assigned pass when no pass is
 * active, because deducting the last session sets active = false. Without the
 * fallback, un-marking a member whose pass had just hit zero restored nothing
 * and they were simply out a session.
 *
 * `passUsed` and `sessionType` are what the caller INTENDS. If the locked read
 * shows the pass is already empty — the other admin in that race got there
 * first — the row is written as a single session rather than as a pass it
 * could not actually take. `deducted` says which happened, so the caller logs
 * the truth.
 */
export async function applyAttendance(input: {
  sessionId: number;
  userId: number;
  attended: boolean;
  passUsed: boolean;
  sessionType: "pass" | "single" | "complimentary" | "online";
  passChange: "deduct" | "restore" | "none";
}): Promise<{
  record: typeof attendance.$inferSelect | undefined;
  balanceBefore: number | null;
  balanceAfter: number | null;
  deducted: boolean;
  /** What happened to the balance, decided here from the locked row. */
  change: "deduct" | "restore" | "none";
  /** The row as it stood before this write, read under the lock. */
  previous: typeof attendance.$inferSelect | null;
}> {
  if (!db) throw new Error("DB unavailable");

  return db.transaction(async (tx) => {
    let balanceBefore: number | null = null;
    let balanceAfter: number | null = null;
    let deducted = false;

    // The member's row for this rehearsal, locked before anything is decided.
    //
    // The caller works out what it wants from a read taken before this
    // transaction began. Two taps close together (tick, then Complimentary or
    // un-tick a moment later) could both read the row from before the first
    // landed: the second then believed no session had been taken, so gave
    // none back, and wrote "complimentary" or "absent" over a pass mark. Four
    // member-nights between 27 October and 24 November were left like that,
    // each a session taken for a night the records say was free or missed.
    //
    // So the balance follows one rule, checked against the locked row: a
    // session comes off when this write starts using the pass, and goes back
    // when it stops using it. input.passChange is no longer trusted for that;
    // whatever the caller thought, the row as it really stands decides.
    const [previous] = await tx
      .select()
      .from(attendance)
      .where(and(eq(attendance.sessionId, input.sessionId), eq(attendance.userId, input.userId)))
      .limit(1)
      .for("update");
    const wasUsingPass = !!previous?.passUsed;
    const change: "deduct" | "restore" | "none" =
      input.passUsed && !wasUsingPass ? "deduct" : !input.passUsed && wasUsingPass ? "restore" : "none";
    input = { ...input, passChange: change };

    if (input.passChange !== "none") {
      const active = await tx
        .select()
        .from(passes)
        .where(and(eq(passes.userId, input.userId), eq(passes.active, true)))
        .orderBy(desc(passes.assignedAt))
        .limit(1)
        .for("update");

      let pass = active[0] ?? null;
      if (!pass && input.passChange === "restore") {
        const latest = await tx
          .select()
          .from(passes)
          .where(eq(passes.userId, input.userId))
          .orderBy(desc(passes.assignedAt))
          .limit(1)
          .for("update");
        pass = latest[0] ?? null;
      }

      if (pass) {
        balanceBefore = pass.remainingSessions;
        if (input.passChange === "deduct" && pass.remainingSessions > 0) {
          balanceAfter = pass.remainingSessions - 1;
          await tx
            .update(passes)
            .set({ remainingSessions: balanceAfter, active: balanceAfter > 0 })
            .where(eq(passes.id, pass.id));
          deducted = true;
        } else if (input.passChange === "restore") {
          balanceAfter = Math.min(pass.remainingSessions + 1, pass.totalSessions);
          await tx
            .update(passes)
            .set({ remainingSessions: balanceAfter, active: true })
            .where(eq(passes.id, pass.id));
        } else {
          balanceAfter = pass.remainingSessions;
        }
      }
    }

    // A pass the caller meant to take but could not is recorded as what it
    // really was, so the row never claims a deduction that did not happen.
    const lostTheRace = input.passChange === "deduct" && !deducted;
    const passUsed = input.passUsed && !lostTheRace;
    const sessionType =
      lostTheRace && input.sessionType === "pass" ? "single" : input.sessionType;

    const existing = await tx
      .select()
      .from(attendance)
      .where(and(eq(attendance.sessionId, input.sessionId), eq(attendance.userId, input.userId)))
      .limit(1);

    if (existing.length > 0) {
      await tx
        .update(attendance)
        .set({
          attended: input.attended,
          passUsed,
          sessionType,
          markedAt: new Date(),
        })
        .where(and(eq(attendance.sessionId, input.sessionId), eq(attendance.userId, input.userId)));
    } else {
      await tx.insert(attendance).values({
        sessionId: input.sessionId,
        userId: input.userId,
        attended: input.attended,
        passUsed,
        sessionType,
        markedAt: new Date(),
      });
    }

    const after = await tx
      .select()
      .from(attendance)
      .where(and(eq(attendance.sessionId, input.sessionId), eq(attendance.userId, input.userId)))
      .limit(1);

    return { record: after[0], balanceBefore, balanceAfter, deducted, change, previous: previous ?? null };
  });
}

/**
 * Adds a member who has actually joined a live rehearsal to the same-date
 * weekly attendance register. The relevant pass or single-session payment
 * has already unlocked access, so this action never deducts a second session.
 */
export async function registerLiveStreamAttendance(streamId: number, userId: number) {
  if (!db) throw new Error("DB unavailable");

  const streamRows = await db.select().from(liveStreams).where(eq(liveStreams.id, streamId)).limit(1);
  const stream = streamRows[0];
  if (!stream) throw new Error("Live stream not found");

  // Both sides converted to Brisbane before the dates are compared. The
  // column holds UTC, and for a 6:30pm rehearsal the UTC date happens to
  // match — which is why this went unnoticed — but a morning or early
  // afternoon stream is the previous day in UTC and would find no session at
  // all. The +10 is the idiom used everywhere else in this file.
  const sessionRows = await db
    .select({ id: sessions.id, title: sessions.title })
    .from(sessions)
    .where(sql`DATE(DATE_ADD(${sessions.sessionDate}, INTERVAL 10 HOUR))
               = DATE(DATE_ADD(${stream.scheduledAt}, INTERVAL 10 HOUR))`)
    .orderBy(desc(sessions.sessionDate))
    .limit(1);
  const session = sessionRows[0];
  if (!session) {
    // Said out loud rather than returned into silence. Somebody joined a
    // live rehearsal and their attendance went nowhere, and the only way to
    // find that out used to be noticing the number was wrong weeks later.
    console.warn(
      `[LiveStream] member ${userId} joined stream ${streamId} but no rehearsal exists on that date — attendance not recorded`,
    );
    return { recorded: false, reason: "no_matching_session" as const };
  }

  const existingRows = await db
    .select()
    .from(attendance)
    .where(and(eq(attendance.sessionId, session.id), eq(attendance.userId, userId)))
    .limit(1);
  const existing = existingRows[0];
  if (existing?.attended) {
    return { recorded: false, alreadyAttended: true, sessionId: session.id };
  }

  await upsertAttendance(session.id, userId, true, false, "online");
  await logActivity({
    userId,
    actorId: userId,
    action: "attendance_marked",
    detail: `Joined live rehearsal: ${stream.title}. Attendance recorded without an additional pass deduction.`,
  });

  return { recorded: true, sessionId: session.id, sessionTitle: session.title };
}

// Returns attendance count + pass-type breakdown for the most recent session
/**
 * How long after its start a rehearsal counts as over.
 *
 * Rehearsals begin at 6:30pm Brisbane, so two hours puts the changeover at
 * 8:30pm — which is what was asked for, and what the room is actually like:
 * the roll is marked and the door money is in by then.
 *
 * Expressed as a duration rather than a wall-clock time so it still means
 * "after the rehearsal" if one is ever scheduled for an afternoon or a
 * Saturday. Nothing here needs a time zone: session dates and now() are both
 * UTC, and the difference between them is the same number of hours wherever
 * you stand.
 */
const SESSION_RUNS_HOURS = 2;

/**
 * The most recent rehearsal that has actually happened.
 *
 * "Last rehearsal" used to mean the newest row in the table, which on a
 * Tuesday afternoon is the rehearsal still hours away. The dashboard showed
 * tonight's date above 0 attended, 0 pass, 0 single — figures that were not
 * wrong so much as not yet true, sitting where last week's real ones should
 * have been. Anyone glancing at it before the doors opened would read a
 * collapse in attendance.
 */
export async function getLastFinishedSession() {
  if (!db) return null;
  const [row] = await db
    .select()
    .from(sessions)
    .where(sql`${sessions.sessionDate} <= DATE_SUB(now(), INTERVAL ${sql.raw(String(SESSION_RUNS_HOURS))} HOUR)`)
    .orderBy(desc(sessions.sessionDate))
    .limit(1);
  return row ?? null;
}

export async function getLastSessionStats() {
  if (!db) return null;

  // The last rehearsal that has HAPPENED — not simply the newest row.
  const sess = await getLastFinishedSession();
  if (!sess) return null;

  // Count attendees grouped by sessionType
  const rows = await db
    .select({
      userId: attendance.userId,
      sessionType: attendance.sessionType,
    })
    .from(attendance)
    .where(and(eq(attendance.sessionId, sess.id), eq(attendance.attended, true)));

  const onlineRows = await db
    .select({ userId: liveStreamAccess.userId })
    .from(liveStreamAccess)
    .innerJoin(liveStreams, eq(liveStreamAccess.streamId, liveStreams.id))
    .where(and(
      sql`DATE(${liveStreams.scheduledAt}) = DATE(${sess.sessionDate})`,
      sql`${liveStreamAccess.grantedAt} >= DATE_SUB(${liveStreams.scheduledAt}, INTERVAL 1 HOUR)`,
      sql`${liveStreamAccess.grantedAt} <= COALESCE(${liveStreams.endsAt}, DATE_ADD(${liveStreams.scheduledAt}, INTERVAL 3 HOUR))`,
    ));

  const stats = calculateSessionAttendanceStats(rows, onlineRows);

  return {
    sessionId: sess.id,
    sessionTitle: sess.title,
    sessionDate: sess.sessionDate,
    ...stats,
  };
}

// Returns per-session attendance breakdown for admin stats view
/**
 * The same figures as getSessionStats, for every session, in three queries.
 *
 * The attendance list shows a row per rehearsal and only fetched the numbers
 * when a row was opened, so a collapsed list said nothing — and the "present"
 * badge on a closed row read 0 whatever the night had been, because the data
 * behind it was not loaded either. Asking per row would be one request per
 * rehearsal and a year of Tuesdays is fifty of them.
 *
 * It reuses calculateSessionAttendanceStats rather than counting again here.
 * Two implementations of "how many attended" is how a summary row and the
 * list beneath it end up disagreeing in front of the person marking the roll.
 */
export async function getAllSessionStats() {
  if (!db) return [];

  const all = await db
    .select({ id: sessions.id, title: sessions.title, sessionDate: sessions.sessionDate })
    .from(sessions)
    .orderBy(desc(sessions.sessionDate));
  if (!all.length) return [];

  const marks = await db
    .select({ sessionId: attendance.sessionId, userId: attendance.userId, sessionType: attendance.sessionType })
    .from(attendance)
    .where(eq(attendance.attended, true));

  // Online joins are matched to a rehearsal by date and by falling inside the
  // stream's window, exactly as the single-session version does.
  const online = await db
    .select({ sessionId: sessions.id, userId: liveStreamAccess.userId })
    .from(sessions)
    .innerJoin(liveStreams, sql`DATE(${liveStreams.scheduledAt}) = DATE(${sessions.sessionDate})`)
    .innerJoin(liveStreamAccess, eq(liveStreamAccess.streamId, liveStreams.id))
    .where(and(
      sql`${liveStreamAccess.grantedAt} >= DATE_SUB(${liveStreams.scheduledAt}, INTERVAL 1 HOUR)`,
      sql`${liveStreamAccess.grantedAt} <= COALESCE(${liveStreams.endsAt}, DATE_ADD(${liveStreams.scheduledAt}, INTERVAL 3 HOUR))`,
    ));

  const marksBySession = new Map<number, { userId: number; sessionType: AttendanceCategory }[]>();
  for (const m of marks) {
    const list = marksBySession.get(m.sessionId) ?? [];
    list.push({ userId: m.userId, sessionType: m.sessionType as AttendanceCategory });
    marksBySession.set(m.sessionId, list);
  }
  const onlineBySession = new Map<number, { userId: number }[]>();
  for (const o of online) {
    const list = onlineBySession.get(o.sessionId) ?? [];
    list.push({ userId: o.userId });
    onlineBySession.set(o.sessionId, list);
  }

  return all.map((s) => ({
    sessionId: s.id,
    sessionTitle: s.title,
    sessionDate: s.sessionDate,
    ...calculateSessionAttendanceStats(
      marksBySession.get(s.id) ?? [],
      onlineBySession.get(s.id) ?? [],
    ),
  }));
}

export async function getSessionStats(sessionId: number) {
  if (!db) return null;

  const sess = await db.select().from(sessions).where(eq(sessions.id, sessionId)).limit(1);
  if (sess.length === 0) return null;

  const rows = await db
    .select({ userId: attendance.userId, sessionType: attendance.sessionType })
    .from(attendance)
    .where(and(eq(attendance.sessionId, sessionId), eq(attendance.attended, true)));

  const onlineRows = await db
    .select({ userId: liveStreamAccess.userId })
    .from(liveStreamAccess)
    .innerJoin(liveStreams, eq(liveStreamAccess.streamId, liveStreams.id))
    .where(and(
      sql`DATE(${liveStreams.scheduledAt}) = DATE(${sess[0].sessionDate})`,
      sql`${liveStreamAccess.grantedAt} >= DATE_SUB(${liveStreams.scheduledAt}, INTERVAL 1 HOUR)`,
      sql`${liveStreamAccess.grantedAt} <= COALESCE(${liveStreams.endsAt}, DATE_ADD(${liveStreams.scheduledAt}, INTERVAL 3 HOUR))`,
    ));

  const stats = calculateSessionAttendanceStats(rows, onlineRows);

  return {
    sessionId,
    sessionTitle: sess[0].title,
    sessionDate: sess[0].sessionDate,
    ...stats,
  };
}

// ─── Passes ───────────────────────────────────────────────────────────────────

export async function getActivePassForUser(userId: number) {
  if (!db) return null;
  const result = await db
    .select()
    .from(passes)
    .where(and(eq(passes.userId, userId), eq(passes.active, true)))
    .orderBy(desc(passes.assignedAt))
    .limit(1);
  return result.length > 0 ? result[0] : null;
}

export async function getAllPassesForUser(userId: number) {
  if (!db) return [];
  return db
    .select()
    .from(passes)
    .where(eq(passes.userId, userId))
    .orderBy(desc(passes.assignedAt));
}

export async function assignPass(data: {
  userId: number;
  totalSessions: number;
  assignedBy: number;
  notes?: string;
}) {
  if (!db) throw new Error("DB unavailable");
  // Deactivate existing active passes
  await db
    .update(passes)
    .set({ active: false })
    .where(and(eq(passes.userId, data.userId), eq(passes.active, true)));
  // Create new pass
  await db.insert(passes).values({
    userId: data.userId,
    totalSessions: data.totalSessions,
    remainingSessions: data.totalSessions,
    assignedBy: data.assignedBy,
    active: true,
    notes: data.notes,
  });
  return getActivePassForUser(data.userId);
}

export async function topUpPass(passId: number, addSessions: number) {
  if (!db) throw new Error("DB unavailable");
  await db
    .update(passes)
    .set({
      totalSessions: sql`totalSessions + ${addSessions}`,
      remainingSessions: sql`remainingSessions + ${addSessions}`,
    })
    .where(eq(passes.id, passId));
    const result = await db.select().from(passes).where(eq(passes.id, passId)).limit(1);
  return result[0];
}

/**
 * Restore exactly one session when un-marking attendance (error correction).
 * Only increments remainingSessions — never exceeds totalSessions.
 */
export async function restorePassSession(passId: number) {
  if (!db) throw new Error("DB unavailable");
  await db
    .update(passes)
    .set({
      remainingSessions: sql`LEAST(remainingSessions + 1, totalSessions)`,
      active: true,
    })
    .where(eq(passes.id, passId));
  const result = await db.select().from(passes).where(eq(passes.id, passId)).limit(1);
  return result[0];
}

export async function setPassRemaining(passId: number, newRemaining: number, reason?: string) {
  if (!db) throw new Error("DB unavailable");
  await db
    .update(passes)
    .set({
      remainingSessions: newRemaining,
      active: newRemaining > 0,
      notes: reason ? sql`CONCAT(COALESCE(notes,''), ' | Admin adj: ', ${reason})` : undefined,
    })
    .where(eq(passes.id, passId));
  const result = await db.select().from(passes).where(eq(passes.id, passId)).limit(1);
  return result[0];
}

// Permanently delete a pass by ID (used for undo after accidental assignment)
export async function deletePassById(passId: number) {
  if (!db) throw new Error("DB unavailable");
  await db.delete(passes).where(eq(passes.id, passId));
  return { deleted: true };
}

export async function deductPassSession(userId: number): Promise<{
  pass: typeof passes.$inferSelect | null;
  newBalance: number;
}> {
  if (!db) throw new Error("DB unavailable");
  const pass = await getActivePassForUser(userId);
  if (!pass || pass.remainingSessions <= 0) return { pass: null, newBalance: 0 };

  const newBalance = pass.remainingSessions - 1;
  await db
    .update(passes)
    .set({ remainingSessions: newBalance, active: newBalance > 0 })
    .where(eq(passes.id, pass.id));

  const updated = await db.select().from(passes).where(eq(passes.id, pass.id)).limit(1);
  return { pass: updated[0], newBalance };
}

// ─── Notifications ────────────────────────────────────────────────────────────

export async function createNotification(data: {
  userId: number;
  type: "pass_low" | "announcement" | "general" | "library" | "document" | "event";
  title: string;
  message: string;
}) {
  if (!db) throw new Error("DB unavailable");
  await db.insert(notifications).values({ ...data, read: false });
}

/**
 * Create a notification for every active member (all users).
 * Fire-and-forget — errors are logged but not thrown.
 */
export async function notifyAllMembers(data: {
  type: "announcement" | "general" | "library" | "document" | "event";
  title: string;
  message: string;
  excludeUserId?: number;
  /** Where tapping the notification should land. Defaults to the home page. */
  url?: string;
}) {
  if (!db) return;
  try {
    const allUsers = await db.select({ id: users.id }).from(users);
    const recipients = allUsers.filter((u) => u.id !== data.excludeUserId).map((u) => u.id);
    const rows = recipients.map((userId) => ({
      userId,
      type: data.type,
      title: data.title,
      message: data.message,
      read: false,
    }));
    if (rows.length > 0) {
      await db.insert(notifications).values(rows);
    }

    // Every in-app notification is also a push. This used to be wired to
    // announcements alone, so new music, documents and performances appeared
    // in the bell and nowhere else — a member had to already be in the app to
    // learn that something had happened in the app.
    //
    // Imported here rather than at the top because webPush imports this
    // module, and loading it eagerly would close the circle.
    //
    // Deliberately not awaited: a push that is slow or failing must never
    // hold up the thing that caused it.
    if (recipients.length) {
      void import("./webPush")
        .then(({ sendPushToUsers }) =>
          sendPushToUsers(recipients, {
            title: data.title,
            body: data.message.length > 140 ? `${data.message.slice(0, 140)}…` : data.message,
            url: data.url ?? "/",
          }),
        )
        .catch((err) => console.error("[notifyAllMembers] push failed:", err));
    }
  } catch (err) {
    console.error("[notifyAllMembers] failed:", err);
  }
}

export async function getUnreadNotifications(userId: number) {
  if (!db) return [];
  return db
    .select()
    .from(notifications)
    .where(and(eq(notifications.userId, userId), eq(notifications.read, false)))
    .orderBy(desc(notifications.createdAt));
}

export async function getAllNotifications(userId: number) {
  if (!db) return [];
  return db
    .select()
    .from(notifications)
    .where(eq(notifications.userId, userId))
    .orderBy(desc(notifications.createdAt))
    .limit(50);
}

export async function markNotificationRead(notificationId: number, userId: number) {
  if (!db) return;
  await db
    .update(notifications)
    .set({ read: true })
    .where(and(eq(notifications.id, notificationId), eq(notifications.userId, userId)));
}

export async function markAllNotificationsRead(userId: number) {
  if (!db) return;
  await db.update(notifications).set({ read: true }).where(eq(notifications.userId, userId));
}

/**
 * Put one back to unread.
 *
 * Reading a notification on a phone is often accidental — a thumb on the
 * wrong card — and until now that was final: the only way to mark something
 * for later was to remember it. Marking unread is how somebody keeps hold of
 * a thing they cannot deal with yet.
 */
export async function markNotificationUnread(notificationId: number, userId: number) {
  if (!db) return;
  await db
    .update(notifications)
    .set({ read: false })
    .where(and(eq(notifications.id, notificationId), eq(notifications.userId, userId)));
}

/**
 * Throw one away.
 *
 * Scoped by userId as well as id, always. Without that, anyone could post an
 * id that is not theirs and delete somebody else's notification — the id is
 * a plain auto-increment, so guessing them takes no skill at all.
 */
export async function deleteNotification(notificationId: number, userId: number) {
  if (!db) return;
  await db
    .delete(notifications)
    .where(and(eq(notifications.id, notificationId), eq(notifications.userId, userId)));
}

/**
 * Clear out everything already read, in one go.
 *
 * Deliberately never touches an unread one. The list holds the last fifty,
 * so for anyone who has been here a while "delete" one at a time is not a
 * real option — and a button that cleared the unread ones too would throw
 * away the thing they had not seen yet.
 */
export async function deleteReadNotifications(userId: number): Promise<number> {
  if (!db) return 0;
  const doomed = await db
    .select({ id: notifications.id })
    .from(notifications)
    .where(and(eq(notifications.userId, userId), eq(notifications.read, true)));
  if (!doomed.length) return 0;
  await db
    .delete(notifications)
    .where(and(eq(notifications.userId, userId), eq(notifications.read, true)));
  return doomed.length;
}

// ─── Announcements ────────────────────────────────────────────────────────────

export async function createAnnouncement(data: {
  title: string;
  body: string;
  category: "event" | "rehearsal" | "general";
  authorId: number;
  pinned?: boolean;
  attachmentUrl?: string;
  attachmentKey?: string;
  attachmentType?: "image" | "video" | "document";
  attachmentName?: string;
}) {
  if (!db) throw new Error("DB unavailable");
  await db.insert(announcements).values({ ...data, pinned: data.pinned ?? false });
  const result = await db
    .select()
    .from(announcements)
    .orderBy(desc(announcements.id))
    .limit(1);
  return result[0];
}

export async function listAnnouncements() {
  if (!db) return [];
  return db
    .select()
    .from(announcements)
    .orderBy(desc(announcements.pinned), desc(announcements.createdAt));
}

export async function deleteAnnouncement(announcementId: number) {
  if (!db) return;
  await db.delete(announcementReads).where(eq(announcementReads.announcementId, announcementId));
  await db.delete(announcements).where(eq(announcements.id, announcementId));
}

export async function markAnnouncementRead(announcementId: number, userId: number) {
  if (!db) return;
  const existing = await db
    .select()
    .from(announcementReads)
    .where(
      and(
        eq(announcementReads.announcementId, announcementId),
        eq(announcementReads.userId, userId)
      )
    )
    .limit(1);
  if (existing.length === 0) {
    await db.insert(announcementReads).values({ announcementId, userId });
  }
}

export async function getAnnouncementViewers(announcementId: number) {
  if (!db) return [];
  const rows = await db
    .select({
      userId: announcementReads.userId,
      readAt: announcementReads.readAt,
      name: users.name,
      firstName: users.firstName,
      lastName: users.lastName,
      avatarUrl: users.avatarUrl,
    })
    .from(announcementReads)
    .leftJoin(users, eq(announcementReads.userId, users.id))
    .where(eq(announcementReads.announcementId, announcementId))
    .orderBy(announcementReads.readAt);
  return rows;
}

export async function getAnnouncementViewCount(announcementId: number): Promise<number> {
  if (!db) return 0;
  const rows = await db
    .select({ count: sql<number>`COUNT(*)` })
    .from(announcementReads)
    .where(eq(announcementReads.announcementId, announcementId));
  return Number(rows[0]?.count ?? 0);
}

export async function getReadAnnouncementIds(userId: number) {
  if (!db) return [];
  const rows = await db
    .select({ announcementId: announcementReads.announcementId })
    .from(announcementReads)
    .where(eq(announcementReads.userId, userId));
  return rows.map((r) => r.announcementId);
}

export async function updateAnnouncement(
  id: number,
  data: { title?: string; body?: string; category?: "event" | "rehearsal" | "general"; pinned?: boolean; attachmentUrl?: string | null; attachmentKey?: string | null; attachmentType?: "image" | "video" | "document" | null; attachmentName?: string | null; }
) {
  if (!db) return;
  await db.update(announcements).set(data).where(eq(announcements.id, id));
}

// ─── Library ──────────────────────────────────────────────────────────────────

export async function createLibraryItem(data: {
  title: string;
  artist?: string;
  type: "sheet_music" | "backing_track";
  fileKey: string;
  fileUrl: string;
  fileName: string;
  mimeType?: string;
  uploadedBy: number;
}) {
  if (!db) throw new Error("DB unavailable");
  await db.insert(libraryItems).values(data);
  const result = await db
    .select()
    .from(libraryItems)
    .orderBy(desc(libraryItems.id))
    .limit(1);
  return result[0];
}

export async function listLibraryItems() {
  if (!db) return [];
  return db.select().from(libraryItems).orderBy(desc(libraryItems.createdAt));
}

export async function deleteLibraryItem(itemId: number) {
  if (!db) return;
  await db.delete(libraryItems).where(eq(libraryItems.id, itemId));
}

export async function updateLibraryItem(
  itemId: number,
  data: Partial<{
    title: string;
    artist: string | null;
    type: "sheet_music" | "backing_track" | "lyrics" | "chord_chart";
    fileKey: string;
    fileUrl: string;
    fileName: string;
    mimeType: string;
  }>
) {
  if (!db) throw new Error("DB unavailable");
  await db.update(libraryItems).set(data).where(eq(libraryItems.id, itemId));
  const [updated] = await db.select().from(libraryItems).where(eq(libraryItems.id, itemId));
  return updated;
}

// ─── Dashboard Stats ──────────────────────────────────────────────────────────

/**
 * Put an admin's rights down, or pick them back up.
 *
 * The role in the row never changes — only the view setting. The check here
 * reads the STORED role deliberately: the caller's effective role is "user"
 * while their rights are down, so gating on that would mean needing admin
 * rights to turn admin rights back on, and an admin would lock themselves
 * out of their own choir with no way back but a database edit.
 *
 * Returns false for anyone whose stored role is not admin, so nobody can
 * grant themselves anything by asking nicely.
 */
export async function setAdminMode(userId: number, on: boolean): Promise<boolean> {
  if (!db) return false;
  const [row] = await db.select({ role: users.role }).from(users).where(eq(users.id, userId)).limit(1);
  if (row?.role !== "admin") return false;
  await db.update(users).set({ adminMode: on }).where(eq(users.id, userId));
  return true;
}

export async function getAdminStats() {
  if (!db) return { totalMembers: 0, totalSessions: 0, totalLibraryItems: 0, totalAnnouncements: 0 };

  const [memberCount] = await db.select({ count: sql<number>`count(*)` }).from(users);
  // "Sessions Held" counted rows, so a rehearsal created on Tuesday morning
  // was held before anybody sang a note.
  const [sessionCount] = await db
    .select({ count: sql<number>`count(*)` })
    .from(sessions)
    .where(sql`${sessions.sessionDate} <= DATE_SUB(now(), INTERVAL ${sql.raw(String(SESSION_RUNS_HOURS))} HOUR)`);
  const [libraryCount] = await db.select({ count: sql<number>`count(*)` }).from(libraryItems);
  const [announcementCount] = await db.select({ count: sql<number>`count(*)` }).from(announcements);

  return {
    totalMembers: Number(memberCount?.count ?? 0),
    totalSessions: Number(sessionCount?.count ?? 0),
    totalLibraryItems: Number(libraryCount?.count ?? 0),
    totalAnnouncements: Number(announcementCount?.count ?? 0),
  };
}

// ─── Pass Orders (Stripe) ─────────────────────────────────────────────────────



export async function createPassOrder(data: {
  userId: number;
  stripeSessionId?: string;
  paymentSessionId?: string;
  paymentProvider?: string;
  passType: string;
  sessionCount: number;
  amountCents: number;
  currency?: string;
  paymentMethod?: "stripe" | "cash" | "square";
  notes?: string;
  status?: "pending" | "paid" | "failed" | "cancelled";
}) {
  if (!db) throw new Error("DB unavailable");
  // Support both legacy stripeSessionId and new paymentSessionId
  const sessionId = data.paymentSessionId ?? data.stripeSessionId ?? null;
  await db.insert(passOrders).values({
    userId: data.userId,
    stripeSessionId: sessionId,
    passType: data.passType,
    sessionCount: data.sessionCount,
    amountCents: data.amountCents,
    currency: data.currency ?? "aud",
    paymentMethod: (data.paymentMethod ?? (data.paymentProvider === "square" ? "square" : "stripe")) as "stripe" | "cash",
    notes: data.notes ?? null,
    status: data.status ?? "pending",
  });
  // For cash orders there is no sessionId, so fetch by userId + passType + most recent
  if (sessionId) {
    const result = await db
      .select()
      .from(passOrders)
      .where(eq(passOrders.stripeSessionId, sessionId))
      .limit(1);
    return result[0];
  }
  const result = await db
    .select()
    .from(passOrders)
    .where(eq(passOrders.userId, data.userId))
    .orderBy(desc(passOrders.createdAt))
    .limit(1);
  return result[0];
}

export async function getPassOrderByStripeSession(stripeSessionId: string) {
  if (!db) return null;
  const result = await db
    .select()
    .from(passOrders)
    .where(eq(passOrders.stripeSessionId, stripeSessionId))
    .limit(1);
  return result.length > 0 ? result[0] : null;
}

/**
 * How far apart a hand-entered card payment and Square's own report of it can
 * plausibly be. Money is often typed in the morning after rehearsal, so a day
 * is not quite enough; a member genuinely buying the same pass twice inside
 * a day and a half is rare, and the admin can still say so.
 */
const CARD_DUPLICATE_WINDOW_HOURS = 36;

/**
 * A paid Square order for this member and amount, recorded recently.
 *
 * A card tapped on the Square reader can reach this database twice: once when
 * Square's webhook matches it to a member by email, and once when an admin
 * records it by hand because they did not see that happen. Either order is
 * possible, and either way the member would get the sessions twice.
 *
 * `handEnteredOnly` narrows it to orders with no Square payment id — the ones
 * an admin typed in — which is what the webhook needs to look for.
 */
export async function findRecentSquareOrder(
  userId: number,
  amountCents: number,
  opts: { handEnteredOnly?: boolean } = {},
) {
  if (!db) return null;
  const conditions = [
    eq(passOrders.userId, userId),
    eq(passOrders.amountCents, amountCents),
    eq(passOrders.paymentMethod, "square"),
    eq(passOrders.status, "paid"),
    sql`${passOrders.createdAt} > DATE_SUB(now(), INTERVAL ${sql.raw(String(CARD_DUPLICATE_WINDOW_HOURS))} HOUR)`,
  ];
  if (opts.handEnteredOnly) conditions.push(isNull(passOrders.stripeSessionId));
  const [row] = await db
    .select()
    .from(passOrders)
    .where(and(...conditions))
    .orderBy(desc(passOrders.createdAt))
    .limit(1);
  return row ?? null;
}

/**
 * Attach Square's payment id to an order an admin entered by hand, so the
 * webhook — and every retry of it — recognises the payment as already
 * recorded instead of granting it a second time.
 */
/**
 * Claim a pending order for granting, atomically: mark it paid only if it is
 * not paid already, and report whether this caller made that change.
 *
 * Three routes grant the pass for an online purchase (Square's webhook, the
 * reconcile that runs when a member comes back from paying, and an admin's
 * manual activate), and each used to check "not paid yet", grant, then mark
 * it paid. Two of them landing in the same second both passed the check and
 * both granted, which is how one $140 order on 1 December made two 10-passes,
 * and how a 5-pass on 24 November appears to have been given twice. A single
 * conditional UPDATE lets exactly one caller through: whoever gets `true`
 * grants; anyone else has lost the race and must do nothing.
 */
export async function claimPassOrderForGrant(orderId: number): Promise<boolean> {
  if (!db) return false;
  const result = await db
    .update(passOrders)
    .set({ status: "paid" })
    .where(and(eq(passOrders.id, orderId), ne(passOrders.status, "paid")));
  return Number((result as unknown as [{ affectedRows?: number }])[0]?.affectedRows ?? 0) === 1;
}

/** Undo a claim whose grant then failed, so a later run can try again. */
export async function releasePassOrderClaim(orderId: number, status: "pending" | "failed" | "cancelled" = "pending") {
  if (!db) return;
  await db.update(passOrders).set({ status }).where(eq(passOrders.id, orderId));
}

export async function claimSquareOrder(orderId: number, paymentId: string) {
  if (!db) return;
  await db.update(passOrders).set({ stripeSessionId: paymentId }).where(eq(passOrders.id, orderId));
}

export async function updatePassOrderStatus(
  stripeSessionId: string,
  status: "pending" | "paid" | "failed" | "cancelled",
  extra?: { stripePaymentIntentId?: string; passId?: number }
) {
  if (!db) return;
  await db
    .update(passOrders)
    .set({ status, ...(extra ?? {}) })
    .where(eq(passOrders.stripeSessionId, stripeSessionId));
}

/** Marks a completed online pass order only after its receipt email has been sent. */
export async function markPassOrderReceiptSent(orderId: number) {
  if (!db) return;
  await db
    .update(passOrders)
    .set({ receiptSentAt: new Date() })
    .where(eq(passOrders.id, orderId));
}

export async function getPassOrdersForUser(userId: number) {
  if (!db) return [];
  return db
    .select()
    .from(passOrders)
    .where(eq(passOrders.userId, userId))
    .orderBy(desc(passOrders.createdAt));
}

export async function getAllPassOrders() {
  if (!db) return [];
  return db
    .select({
      id: passOrders.id,
      userId: passOrders.userId,
      stripeSessionId: passOrders.stripeSessionId,
      paymentSessionId: passOrders.paymentSessionId,
      passType: passOrders.passType,
      sessionCount: passOrders.sessionCount,
      amountCents: passOrders.amountCents,
      currency: passOrders.currency,
      status: passOrders.status,
      paymentMethod: passOrders.paymentMethod,
      paymentChannel: passOrders.paymentChannel,
      notes: passOrders.notes,
      passId: passOrders.passId,
      receiptSentAt: passOrders.receiptSentAt,
      createdAt: passOrders.createdAt,
      userName: users.name,
      userFirstName: users.firstName,
      userLastName: users.lastName,
      userEmail: users.email,
    })
    .from(passOrders)
    .leftJoin(users, eq(passOrders.userId, users.id))
    .orderBy(desc(passOrders.createdAt));
}

/** Monthly completed Square pass purchases and receipt delivery status for administrators. */
export async function getMonthlyOnlinePassSalesSummary() {
  if (!db) return [];
  return db
    .select({
      month: sql<string>`DATE_FORMAT(${passOrders.createdAt}, '%Y-%m')`,
      purchaseCount: sql<number>`COUNT(*)`,
      revenueCents: sql<number>`COALESCE(SUM(${passOrders.amountCents}), 0)`,
      receiptsIssued: sql<number>`COALESCE(SUM(CASE WHEN ${passOrders.receiptSentAt} IS NOT NULL THEN 1 ELSE 0 END), 0)`,
      receiptsNotIssued: sql<number>`COALESCE(SUM(CASE WHEN ${passOrders.receiptSentAt} IS NULL THEN 1 ELSE 0 END), 0)`,
    })
    .from(passOrders)
    .where(and(eq(passOrders.status, "paid"), eq(passOrders.paymentMethod, "square")))
    .groupBy(sql`DATE_FORMAT(${passOrders.createdAt}, '%Y-%m')`)
    .orderBy(sql`DATE_FORMAT(${passOrders.createdAt}, '%Y-%m') DESC`);
}

// ─── Direct Messages ─────────────────────────────────────────────────────────

/**
 * Tell somebody they have a message.
 *
 * Every chat path — direct, group and conversation — inserted its row and
 * stopped. No notification, no push, nothing in the bell. The only sign a
 * message had arrived was a number beside Chat in the sidebar, which on a
 * phone is behind the menu button: in practice the recipient found out next
 * time they happened to open the app and look. A chat that does not ring is
 * a chat people stop trusting.
 *
 * ONE NOTIFICATION PER CONVERSATION PER QUIET WINDOW. A lively exchange is
 * thirty messages in ten minutes, and thirty buzzes is how somebody turns
 * notifications off for good — taking rehearsal changes and new music with
 * them. The window is judged from the MESSAGES themselves (was there an
 * earlier one from the same sender in the same place?) rather than from a
 * new column, because the messages already know.
 *
 * The notification type is "general" deliberately. Adding a "message" value
 * to the enum is a MODIFY COLUMN, which the schema reconciler cannot do and
 * which needs somebody sitting at a terminal answering prompts — not worth
 * it for an icon. The title carries the meaning instead.
 *
 * Never throws. A message must send whether or not anybody can be told
 * about it.
 */
export async function notifyChatMessage(data: {
  fromUserId: number;
  recipientIds: number[];
  body: string;
  /** "Andy McLucas" or "Sopranos" — what the member sees as the source. */
  source: string;
  /** True when `source` is a group rather than a person. */
  isGroup: boolean;
  /** Was this sender already noisy in this conversation lately? */
  alreadyNotifiedRecently: boolean;
}) {
  if (!db) return;
  try {
    // Never notify the sender, even when they are a participant.
    const recipients = [...new Set(data.recipientIds)].filter((id) => id !== data.fromUserId);
    if (!recipients.length || data.alreadyNotifiedRecently) return;

    const [sender] = await db
      .select({ firstName: users.firstName, lastName: users.lastName, name: users.name })
      .from(users)
      .where(eq(users.id, data.fromUserId))
      .limit(1);
    const who =
      [sender?.firstName, sender?.lastName].filter(Boolean).join(" ") || sender?.name || "A member";

    // Both forms start with the literal "Message from " on purpose: the bell
    // keys off that prefix to show a chat icon instead of the generic info
    // one, since the type has to be "general" (see above). The prefix is
    // written here and read in NotificationList — both sides are ours, so no
    // group name or display name can fake it, because it comes first.
    const title = data.isGroup
      ? `${CHAT_TITLE_PREFIX}${who} in ${data.source}`
      : `${CHAT_TITLE_PREFIX}${who}`;
    // The preview, on one line. A pasted paragraph with newlines in it turns
    // a notification into a wall.
    const flat = data.body.replace(/\s+/g, " ").trim();
    const preview = flat.length > 140 ? `${flat.slice(0, 139)}…` : flat;

    await db.insert(notifications).values(
      recipients.map((userId) => ({ userId, type: "general" as const, title, message: preview, read: false })),
    );

    // Imported here rather than at the top because webPush imports this
    // module. Not awaited: a slow push must never hold up a chat message.
    void import("./webPush")
      .then(({ sendPushToUsers }) =>
        sendPushToUsers(recipients, {
          title,
          body: preview,
          // The same conversation the notification opens (lib/notificationLink).
          url: `/messages?${new URLSearchParams(data.isGroup ? { from: who, in: data.source } : { from: who }).toString()}`,
        }),
      )
      .catch((err) => console.error("[notifyChatMessage] push failed:", err));
  } catch (err) {
    console.error("[notifyChatMessage] failed:", err);
  }
}

/** Minutes of quiet before the same conversation may buzz somebody again. */
const CHAT_QUIET_MINUTES = 5;

/**
 * Every chat notification's title begins with this. The bell uses it to tell
 * a message apart from the other "general" notices. Change it here and in
 * client/components/NotificationList.tsx together, or chat notices quietly
 * go back to looking like generic ones.
 */
export const CHAT_TITLE_PREFIX = "Message from ";

export async function sendDirectMessage(fromUserId: number, toUserId: number, body: string) {
  if (!db) throw new Error("DB unavailable");

  // Asked BEFORE the insert, or this message would find itself and conclude
  // it had already announced its own arrival.
  const [recent] = await db
    .select({ id: directMessages.id })
    .from(directMessages)
    .where(and(
      eq(directMessages.fromUserId, fromUserId),
      eq(directMessages.toUserId, toUserId),
      sql`${directMessages.createdAt} > DATE_SUB(now(), INTERVAL ${sql.raw(String(CHAT_QUIET_MINUTES))} MINUTE)`,
    ))
    .limit(1);

  await db.insert(directMessages).values({ fromUserId, toUserId, body });
  const result = await db
    .select()
    .from(directMessages)
    .orderBy(desc(directMessages.id))
    .limit(1);

  void notifyChatMessage({
    fromUserId,
    recipientIds: [toUserId],
    body,
    source: "",
    isGroup: false,
    alreadyNotifiedRecently: Boolean(recent),
  });

  return result[0];
}

export async function getConversation(userA: number, userB: number) {
  if (!db) return [];
  return db
    .select()
    .from(directMessages)
    .where(
      sql`(fromUserId = ${userA} AND toUserId = ${userB}) OR (fromUserId = ${userB} AND toUserId = ${userA})`
    )
    .orderBy(directMessages.createdAt);
}

export async function getConversationList(userId: number) {
  // Returns the most recent message per conversation partner
  if (!db) return [];

  // Get all messages involving this user
  const msgs = await db
    .select({
      id: directMessages.id,
      fromUserId: directMessages.fromUserId,
      toUserId: directMessages.toUserId,
      body: directMessages.body,
      readAt: directMessages.readAt,
      createdAt: directMessages.createdAt,
    })
    .from(directMessages)
    .where(
      sql`fromUserId = ${userId} OR toUserId = ${userId}`
    )
    .orderBy(desc(directMessages.createdAt));

  // Deduplicate by partner
  const seen = new Set<number>();
  const conversations: typeof msgs = [];
  for (const msg of msgs) {
    const partnerId = msg.fromUserId === userId ? msg.toUserId : msg.fromUserId;
    if (!seen.has(partnerId)) {
      seen.add(partnerId);
      conversations.push(msg);
    }
  }
  return conversations;
}

export async function markMessagesRead(fromUserId: number, toUserId: number) {
  if (!db) return;
  await db
    .update(directMessages)
    .set({ readAt: new Date() })
    .where(
      and(
        eq(directMessages.fromUserId, fromUserId),
        eq(directMessages.toUserId, toUserId),
        sql`readAt IS NULL`
      )
    );
}

export async function getUnreadMessageCount(userId: number) {
  if (!db) return 0;
  const result = await db
    .select({ count: sql<number>`count(*)` })
    .from(directMessages)
    .where(
      and(
        eq(directMessages.toUserId, userId),
        sql`readAt IS NULL`
      )
    );
  return Number(result[0]?.count ?? 0);
}

// ─── Events ───────────────────────────────────────────────────────────────────



export async function createEvent(data: {
  title: string;
  description?: string;
  location?: string;
  eventDate: Date;
  endDate?: Date;
  category: "concert" | "rehearsal" | "social" | "workshop" | "other";
  createdBy: number;
  imageUrl?: string;
  imageKey?: string;
}) {
  if (!db) throw new Error("DB unavailable");
  await db.insert(events).values(data);
  const result = await db.select().from(events).orderBy(desc(events.id)).limit(1);
  return result[0];
}

export async function listEvents() {
  if (!db) return [];
  return db.select().from(events).orderBy(events.eventDate);
}

export async function updateEvent(
  id: number,
  data: Partial<{
    title: string;
    description: string;
    location: string;
    eventDate: Date;
    endDate: Date;
    category: "concert" | "rehearsal" | "social" | "workshop" | "other";
    imageUrl: string | null;
    imageKey: string | null;
  }>
) {
  if (!db) return;
  await db.update(events).set(data).where(eq(events.id, id));
}

export async function deleteEvent(id: number) {
  if (!db) return;
  // Delete related RSVPs first to avoid orphaned rows
  await db.delete(eventRsvps).where(eq(eventRsvps.eventId, id));
  await db.delete(events).where(eq(events.id, id));
}

// ─── Event RSVPs ─────────────────────────────────────────────────────────────

export async function upsertEventRsvp(eventId: number, userId: number, status: "attending" | "not_attending") {
  if (!db) throw new Error("DB unavailable");
  const existing = await db.select().from(eventRsvps)
    .where(and(eq(eventRsvps.eventId, eventId), eq(eventRsvps.userId, userId)))
    .limit(1);
  if (existing.length > 0) {
    await db.update(eventRsvps).set({ status }).where(eq(eventRsvps.id, existing[0].id));
  } else {
    await db.insert(eventRsvps).values({ eventId, userId, status });
  }
}

export async function getEventRsvp(eventId: number, userId: number) {
  if (!db) return null;
  const result = await db.select().from(eventRsvps)
    .where(and(eq(eventRsvps.eventId, eventId), eq(eventRsvps.userId, userId)))
    .limit(1);
  return result[0] ?? null;
}

export async function getEventRsvpCounts(eventId: number) {
  if (!db) return { attending: 0, not_attending: 0 };
  const rows = await db.select().from(eventRsvps).where(eq(eventRsvps.eventId, eventId));
  return {
    attending: rows.filter(r => r.status === "attending").length,
    not_attending: rows.filter(r => r.status === "not_attending").length,
  };
}

export async function getEventRsvpList(eventId: number) {
  if (!db) return [];
  const rows = await db.select({
    id: eventRsvps.id,
    userId: eventRsvps.userId,
    status: eventRsvps.status,
    name: users.name,
    firstName: users.firstName,
    lastName: users.lastName,
  })
    .from(eventRsvps)
    .leftJoin(users, eq(eventRsvps.userId, users.id))
    .where(eq(eventRsvps.eventId, eventId))
    .orderBy(eventRsvps.status);
  return rows;
}

// ─── Groups ───────────────────────────────────────────────────────────────────

export async function createGroup(data: { name: string; description?: string; createdBy: number }) {
  if (!db) throw new Error("DB unavailable");
  await db.insert(groups).values(data);
  const result = await db.select().from(groups).orderBy(desc(groups.id)).limit(1);
  const group = result[0]!;
  // Add creator as owner
  await db.insert(groupMembers).values({
    groupId: group.id,
    userId: data.createdBy,
    role: "owner",
    status: "approved",
    joinedAt: new Date(),
  });
  return group;
}

export async function listGroups() {
  if (!db) return [];
  return db.select().from(groups).orderBy(desc(groups.createdAt));
}

export async function getGroupById(id: number) {
  if (!db) return null;
  const result = await db.select().from(groups).where(eq(groups.id, id)).limit(1);
  return result[0] ?? null;
}

export async function updateGroup(id: number, data: Partial<{ name: string; description: string }>) {
  if (!db) return;
  await db.update(groups).set(data).where(eq(groups.id, id));
}

export async function deleteGroup(id: number) {
  if (!db) return;
  await db.delete(groupMessages).where(eq(groupMessages.groupId, id));
  await db.delete(groupMembers).where(eq(groupMembers.groupId, id));
  await db.delete(groups).where(eq(groups.id, id));
}

export async function getGroupMembers(groupId: number) {
  if (!db) return [];
  return db
    .select({
      id: groupMembers.id,
      groupId: groupMembers.groupId,
      userId: groupMembers.userId,
      role: groupMembers.role,
      status: groupMembers.status,
      invitedBy: groupMembers.invitedBy,
      joinedAt: groupMembers.joinedAt,
      createdAt: groupMembers.createdAt,
      userName: users.name,
      userFirstName: users.firstName,
      userLastName: users.lastName,
      userEmail: users.email,
    })
    .from(groupMembers)
    .leftJoin(users, eq(groupMembers.userId, users.id))
    .where(eq(groupMembers.groupId, groupId));
}

export async function getGroupMembership(groupId: number, userId: number) {
  if (!db) return null;
  const result = await db
    .select()
    .from(groupMembers)
    .where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.userId, userId)))
    .limit(1);
  return result[0] ?? null;
}

export async function getUserGroups(userId: number) {
  if (!db) return [];
  return db
    .select({
      id: groups.id,
      name: groups.name,
      description: groups.description,
      createdBy: groups.createdBy,
      createdAt: groups.createdAt,
      role: groupMembers.role,
      status: groupMembers.status,
    })
    .from(groupMembers)
    .innerJoin(groups, eq(groupMembers.groupId, groups.id))
    .where(and(eq(groupMembers.userId, userId), eq(groupMembers.status, "approved")));
}

// Admin: add a user directly as an approved member (bypasses invite flow)
export async function addGroupMemberDirectly(groupId: number, userId: number, addedBy: number) {
  if (!db) throw new Error("DB unavailable");
  const existing = await getGroupMembership(groupId, userId);
  if (existing) {
    // If already exists but not approved, promote to approved
    if (existing.status !== "approved") {
      await db
        .update(groupMembers)
        .set({ status: "approved", joinedAt: new Date() })
        .where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.userId, userId)));
    }
    return;
  }
  await db.insert(groupMembers).values({
    groupId,
    userId,
    role: "member",
    status: "approved",
    invitedBy: addedBy,
    joinedAt: new Date(),
  });
}

export async function inviteToGroup(groupId: number, userId: number, invitedBy: number) {
  if (!db) throw new Error("DB unavailable");
  // Check not already a member
  const existing = await getGroupMembership(groupId, userId);
  if (existing) return existing;
  await db.insert(groupMembers).values({
    groupId,
    userId,
    role: "member",
    status: "invited",
    invitedBy,
  });
  const result = await db
    .select()
    .from(groupMembers)
    .where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.userId, userId)))
    .limit(1);
  return result[0];
}

export async function requestJoinGroup(groupId: number, userId: number) {
  if (!db) throw new Error("DB unavailable");
  const existing = await getGroupMembership(groupId, userId);
  if (existing) return existing;
  await db.insert(groupMembers).values({
    groupId,
    userId,
    role: "member",
    status: "pending",
  });
  const result = await db
    .select()
    .from(groupMembers)
    .where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.userId, userId)))
    .limit(1);
  return result[0];
}

export async function respondToGroupRequest(
  groupId: number,
  userId: number,
  approve: boolean
) {
  if (!db) return;
  if (approve) {
    await db
      .update(groupMembers)
      .set({ status: "approved", joinedAt: new Date() })
      .where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.userId, userId)));
  } else {
    await db
      .update(groupMembers)
      .set({ status: "rejected" })
      .where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.userId, userId)));
  }
}

export async function acceptGroupInvite(groupId: number, userId: number) {
  if (!db) return;
  await db
    .update(groupMembers)
    .set({ status: "approved", joinedAt: new Date() })
    .where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.userId, userId)));
}

export async function removeGroupMember(groupId: number, userId: number) {
  if (!db) return;
  await db
    .delete(groupMembers)
    .where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.userId, userId)));
}

// ─── Group Messages ───────────────────────────────────────────────────────────

export async function sendGroupMessage(groupId: number, fromUserId: number, body: string) {
  if (!db) throw new Error("DB unavailable");

  // Asked before the insert, so this message does not find itself.
  const [recent] = await db
    .select({ id: groupMessages.id })
    .from(groupMessages)
    .where(and(
      eq(groupMessages.groupId, groupId),
      eq(groupMessages.fromUserId, fromUserId),
      sql`${groupMessages.createdAt} > DATE_SUB(now(), INTERVAL ${sql.raw(String(CHAT_QUIET_MINUTES))} MINUTE)`,
    ))
    .limit(1);

  await db.insert(groupMessages).values({ groupId, fromUserId, body });
  const result = await db
    .select()
    .from(groupMessages)
    .orderBy(desc(groupMessages.id))
    .limit(1);

  // Approved members only. Somebody with a pending request, or one who was
  // turned down, can neither open the group nor read the message, so buzzing
  // them is both useless and a small leak of what is being said in there.
  const [group] = await db.select({ name: groups.name }).from(groups).where(eq(groups.id, groupId)).limit(1);
  const members = await db
    .select({ userId: groupMembers.userId })
    .from(groupMembers)
    .where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.status, "approved")));

  void notifyChatMessage({
    fromUserId,
    recipientIds: members.map((m) => m.userId),
    body,
    source: group?.name ?? "a group",
    isGroup: true,
    alreadyNotifiedRecently: Boolean(recent),
  });

  return result[0];
}

export async function getGroupMessages(groupId: number, limit = 100) {
  if (!db) return [];
  return db
    .select({
      id: groupMessages.id,
      groupId: groupMessages.groupId,
      fromUserId: groupMessages.fromUserId,
      body: groupMessages.body,
      createdAt: groupMessages.createdAt,
      fromUserName: users.name,
      fromUserFirstName: users.firstName,
      fromUserLastName: users.lastName,
    })
    .from(groupMessages)
    .leftJoin(users, eq(groupMessages.fromUserId, users.id))
    .where(eq(groupMessages.groupId, groupId))
    .orderBy(groupMessages.createdAt)
    .limit(limit);
}

export async function getUserPendingInvites(userId: number) {
  if (!db) return [];
  return db
    .select({
      id: groupMembers.id,
      groupId: groupMembers.groupId,
      groupName: groups.name,
      groupDescription: groups.description,
      status: groupMembers.status,
      invitedBy: groupMembers.invitedBy,
      createdAt: groupMembers.createdAt,
    })
    .from(groupMembers)
    .innerJoin(groups, eq(groupMembers.groupId, groups.id))
    .where(
      and(
        eq(groupMembers.userId, userId),
        eq(groupMembers.status, "invited")
      )
    );
}

// ─── Admin: Delete User (cascade) ────────────────────────────────────────────

export async function deleteUser(userId: number) {
  if (!db) throw new Error("DB unavailable");

  // Cascade: remove all user-related data before deleting the user row
  await db.delete(attendance).where(eq(attendance.userId, userId));
  await db.delete(passes).where(eq(passes.userId, userId));
  await db.delete(notifications).where(eq(notifications.userId, userId));
  await db.delete(announcementReads).where(eq(announcementReads.userId, userId));
  await db.delete(directMessages).where(eq(directMessages.fromUserId, userId));
  await db.delete(directMessages).where(eq(directMessages.toUserId, userId));
  await db.delete(groupMembers).where(eq(groupMembers.userId, userId));
  await db.delete(eventRsvps).where(eq(eventRsvps.userId, userId));
  // Remove group messages sent by this user
  await db.delete(groupMessages).where(eq(groupMessages.fromUserId, userId));
  // Finally delete the user
  await db.delete(users).where(eq(users.id, userId));
}

// ─── Admin: Financial Members ─────────────────────────────────────────────────

export async function getFinancialMembers() {
  if (!db) return [];

  // Get all paid pass orders joined with user info, ordered by most recent first
  const rows = await db
    .select({
      userId: passOrders.userId,
      userName: users.name,
      userFirstName: users.firstName,
      userLastName: users.lastName,
      userEmail: users.email,
      passType: passOrders.passType,
      sessionCount: passOrders.sessionCount,
      amountCents: passOrders.amountCents,
      currency: passOrders.currency,
      status: passOrders.status,
      paymentMethod: passOrders.paymentMethod,
      notes: passOrders.notes,
      orderId: passOrders.id,
      createdAt: passOrders.createdAt,
    })
    .from(passOrders)
    .leftJoin(users, eq(passOrders.userId, users.id))
    .where(eq(passOrders.status, "paid"))
    .orderBy(desc(passOrders.createdAt));

  // Group by user: keep all orders but also surface last purchase per user
  const byUser = new Map<
    number,
    {
      userId: number;
      userName: string | null;
      userEmail: string | null;
      orders: {
        orderId: number;
        passType: string;
        sessionCount: number;
        amountCents: number;
        currency: string;
        paymentMethod: string | null;
        notes: string | null;
        createdAt: Date;
      }[];
      lastPurchaseType: string;
      lastPurchaseDate: Date;
      totalSpentCents: number;
    }
  >();

  for (const row of rows) {
    if (!row.userId) continue;
    if (!byUser.has(row.userId)) {
      byUser.set(row.userId, {
        userId: row.userId,
        userName: row.userName,
        userEmail: row.userEmail,
        orders: [],
        lastPurchaseType: row.passType,
        lastPurchaseDate: row.createdAt,
        totalSpentCents: 0,
      });
    }
    const entry = byUser.get(row.userId)!;
    entry.orders.push({
        orderId: row.orderId,
        passType: row.passType,
        sessionCount: row.sessionCount,
        amountCents: row.amountCents,
        currency: row.currency,
        paymentMethod: row.paymentMethod ?? null,
        notes: row.notes ?? null,
        createdAt: row.createdAt,
      });
    entry.totalSpentCents += row.amountCents;
    // Keep the most recent as lastPurchase (rows are already desc by createdAt)
    if (row.createdAt > entry.lastPurchaseDate) {
      entry.lastPurchaseType = row.passType;
      entry.lastPurchaseDate = row.createdAt;
    }
  }

  return Array.from(byUser.values()).sort(
    (a, b) => b.lastPurchaseDate.getTime() - a.lastPurchaseDate.getTime()
  );
}

// ─── Live Stream Rehearsals ────────────────────────────────────────────────────


export async function listLiveStreams() {
  if (!db) return [];
  return db.select().from(liveStreams).orderBy(desc(liveStreams.scheduledAt));
}

export async function getLiveStreamById(id: number) {
  if (!db) return null;
  const rows = await db.select().from(liveStreams).where(eq(liveStreams.id, id)).limit(1);
  return rows[0] ?? null;
}

export async function createLiveStream(data: {
  title: string;
  description?: string;
  streamUrl: string;
  scheduledAt: Date;
  endsAt?: Date;
  createdBy: number;
}) {
  if (!db) return null;
  const [result] = await db.insert(liveStreams).values(data);
  const id = (result as { insertId: number }).insertId;
  const rows = await db.select().from(liveStreams).where(eq(liveStreams.id, id)).limit(1);
  return rows[0] ?? null;
}

export async function updateLiveStream(
  id: number,
  data: Partial<{
    title: string;
    description: string;
    streamUrl: string;
    scheduledAt: Date;
    endsAt: Date | null;
  }>
) {
  if (!db) return;
  await db.update(liveStreams).set(data).where(eq(liveStreams.id, id));
}

export async function deleteLiveStream(id: number) {
  if (!db) return;
  // Cascade: remove access records first
  await db.delete(liveStreamAccess).where(eq(liveStreamAccess.streamId, id));
  await db.delete(liveStreams).where(eq(liveStreams.id, id));
}

export async function getLiveStreamAccessForUser(userId: number) {
  if (!db) return [];
  return db
    .select()
    .from(liveStreamAccess)
    .where(eq(liveStreamAccess.userId, userId));
}

export async function getLiveStreamAccessForStream(streamId: number) {
  if (!db) return [];
  return db
    .select({
      id: liveStreamAccess.id,
      streamId: liveStreamAccess.streamId,
      userId: liveStreamAccess.userId,
      accessType: liveStreamAccess.accessType,
      stripeSessionId: liveStreamAccess.stripeSessionId,
      grantedAt: liveStreamAccess.grantedAt,
      userName: users.name,
      userFirstName: users.firstName,
      userLastName: users.lastName,
      userEmail: users.email,
    })
    .from(liveStreamAccess)
    .leftJoin(users, eq(liveStreamAccess.userId, users.id))
    .where(eq(liveStreamAccess.streamId, streamId))
    .orderBy(desc(liveStreamAccess.grantedAt));
}

export async function hasLiveStreamAccess(streamId: number, userId: number) {
  if (!db) return false;
  const rows = await db
    .select({ id: liveStreamAccess.id })
    .from(liveStreamAccess)
    .where(
      and(
        eq(liveStreamAccess.streamId, streamId),
        eq(liveStreamAccess.userId, userId)
      )
    )
    .limit(1);
  return rows.length > 0;
}

export async function grantLiveStreamAccess(data: {
  streamId: number;
  userId: number;
  accessType: "pass" | "single_purchase";
  stripeSessionId?: string;
}) {
  if (!db) return null;
  await db.insert(liveStreamAccess).values(data);
  return true;
}

export async function getLiveStreamAccessByStripeSession(stripeSessionId: string) {
  if (!db) return null;
  const rows = await db
    .select()
    .from(liveStreamAccess)
    .where(eq(liveStreamAccess.stripeSessionId, stripeSessionId))
    .limit(1);
  return rows[0] ?? null;
}

// ─── Admin: Manual Member Creation ───────────────────────────────────────────

export async function createManualMember(data: {
  name: string;
  email: string;
  role?: "user" | "admin";
  firstName?: string;
  lastName?: string;
  phone?: string;
  address?: string;
  dateOfBirth?: string;
  allergens?: string;
  voicePart?: "soprano1" | "soprano2" | "altoHigh" | "altoLow" | "tenor" | "bass";
  singingExperience?: "beginner" | "some_experience" | "intermediate" | "advanced" | "professional";
}) {
  if (!db) throw new Error("DB unavailable");
  // Use email as a synthetic openId for manually-created accounts
  const syntheticOpenId = `manual:${data.email.toLowerCase().trim()}`;
  // Check if a user with this email already exists
  const existing = await db
    .select()
    .from(users)
    .where(sameEmail(data.email))
    .limit(1);
  if (existing.length > 0) throw new Error("A member with this email already exists");
  await db.insert(users).values({
    openId: syntheticOpenId,
    name: data.name.trim(),
    email: data.email.toLowerCase().trim(),
    loginMethod: "manual",
    role: data.role ?? "user",
    firstName: data.firstName ?? null,
    lastName: data.lastName ?? null,
    phone: data.phone ?? null,
    address: data.address ?? null,
    dateOfBirth: data.dateOfBirth ?? null,
    allergens: data.allergens ?? null,
    voicePart: data.voicePart ?? null,
    singingExperience: data.singingExperience ?? null,
  });
  const result = await db
    .select()
    .from(users)
    .where(eq(users.openId, syntheticOpenId))
    .limit(1);
  return result[0];
}

// ─── Admin: Record Cash Payment ───────────────────────────────────────────────

/**
 * The rehearsal that money recorded on a given day belongs to.
 *
 * Rehearsals are weekly, on a Tuesday. Cash and EFTPOS are taken on the night
 * and entered afterwards — "that money should always land Tuesday or
 * Wednesday" — so the rehearsal it belongs to is the most recent one on or
 * before the day it was entered, and never one from a previous week.
 *
 * Days are Brisbane days. The database keeps timestamps in UTC and Brisbane is
 * UTC+10, so anything entered before 10am local is on the previous UTC day;
 * comparing raw dates would push a Wednesday-morning entry back onto the
 * Tuesday by accident and a Tuesday-morning one onto the Monday, which is
 * wrong for a different reason. INTERVAL 10 HOUR moves both sides into
 * Brisbane before the comparison, the same way getWeeklyIncome does it.
 */
export async function getSessionForPaymentOn(when: Date) {
  if (!db) return null;
  const rows = await db
    .select({ id: sessions.id, title: sessions.title, sessionDate: sessions.sessionDate })
    .from(sessions)
    .where(
      sql`DATE(DATE_ADD(${sessions.sessionDate}, INTERVAL 10 HOUR))
            <= DATE(DATE_ADD(${when}, INTERVAL 10 HOUR))`,
    )
    .orderBy(desc(sessions.sessionDate))
    .limit(1);
  const found = rows[0];
  if (!found) return null;

  // Never reach back past the previous rehearsal: a week-old session means
  // nobody recorded that night's takings, and quietly adding this week's money
  // to it would be worse than leaving it unattached.
  const daysBetween =
    (new Date(when).getTime() - new Date(found.sessionDate).getTime()) / 86_400_000;
  return daysBetween <= 6.5 ? found : null;
}

export async function recordCashPayment(data: {
  userId: number;
  passType: string;
  sessionCount: number;
  amountCents: number;
  adminId: number;
  notes?: string;
  // "square" is for a payment Square took that never reached the webhook —
  // one made before the webhook existed, or a link sent from the Square
  // dashboard. It is recorded as square rather than cash on purpose: the
  // income tile sums Square from Square's own API and cash from this table,
  // so calling a card payment "cash" counts the same money twice.
  paymentMethod?: "cash" | "complimentary" | "square";
  /**
   * How the money actually arrived. The rail above cannot say: a bank
   * transfer and notes in a tin both have to be recorded as "cash" so the
   * income tile counts them, because neither is in Square's API. This is
   * what the financials breakdown reads.
   */
  paymentChannel?: "cash" | "eft" | "card" | "complimentary" | "other";
  /** The rehearsal the money was taken at. Defaults to the one it belongs to. */
  sessionId?: number;
}) {
  if (!db) throw new Error("DB unavailable");

  // Money is counted at a rehearsal and typed in afterwards, often the next
  // morning. Record which rehearsal it belongs to rather than leaving it to be
  // inferred from the day somebody happened to open the laptop.
  const sessionId = data.sessionId ?? (await getSessionForPaymentOn(new Date()))?.id ?? null;

  // 1. Create a pass order record (no Stripe session)
  await db.insert(passOrders).values({
    userId: data.userId,
    stripeSessionId: null,
    passType: data.passType,
    sessionCount: data.sessionCount,
    amountCents: data.amountCents,
    currency: "aud",
    paymentMethod: data.paymentMethod ?? "cash",
    paymentChannel: data.paymentChannel ?? null,
    sessionId,
    notes: data.notes ?? null,
    status: "paid",
  });

  // 2. Assign / top-up the pass
  const existingPass = await getActivePassForUser(data.userId);
  let passId: number;
  if (existingPass) {
    const newBalance = existingPass.remainingSessions + data.sessionCount;
    await db
      .update(passes)
      .set({
        remainingSessions: newBalance,
        totalSessions: sql`totalSessions + ${data.sessionCount}`,
        active: true,
      })
      .where(eq(passes.id, existingPass.id));
    passId = existingPass.id;
  } else {
    await db.insert(passes).values({
      userId: data.userId,
      totalSessions: data.sessionCount,
      remainingSessions: data.sessionCount,
      assignedBy: data.adminId,
      active: true,
    });
    const newPass = await db
      .select()
      .from(passes)
      .where(eq(passes.userId, data.userId))
      .orderBy(desc(passes.assignedAt))
      .limit(1);
    passId = newPass[0].id;
  }

  // 3. Link the order to the pass
  await db
    .update(passOrders)
    .set({ passId })
    .where(
      and(
        eq(passOrders.userId, data.userId),
        eq(passOrders.paymentMethod, "cash"),
        eq(passOrders.status, "paid")
      )
    );

  return { success: true, passId };
}

// ─── Documents ────────────────────────────────────────────────────────────────

export async function listDocuments() {
  if (!db) return [];
  return db
    .select({
      id: documents.id,
      title: documents.title,
      description: documents.description,
      fileName: documents.fileName,
      fileKey: documents.fileKey,
      fileUrl: documents.fileUrl,
      mimeType: documents.mimeType,
      fileSizeBytes: documents.fileSizeBytes,
      uploadedBy: documents.uploadedBy,
      createdAt: documents.createdAt,
      uploaderName: users.name,
      uploaderFirstName: users.firstName,
      uploaderLastName: users.lastName,
    })
    .from(documents)
    .leftJoin(users, eq(documents.uploadedBy, users.id))
    .orderBy(desc(documents.createdAt));
}

export async function createDocument(data: {
  title: string;
  description?: string;
  fileName: string;
  fileKey: string;
  fileUrl: string;
  mimeType: string;
  fileSizeBytes?: number;
  uploadedBy: number;
}) {
  if (!db) throw new Error("DB unavailable");
  await db.insert(documents).values(data);
  const result = await db
    .select()
    .from(documents)
    .orderBy(desc(documents.id))
    .limit(1);
  return result[0];
}

export async function updateDocument(
  id: number,
  data: Partial<{ title: string; description: string }>
) {
  if (!db) throw new Error("DB unavailable");
  await db.update(documents).set(data).where(eq(documents.id, id));
  const result = await db.select().from(documents).where(eq(documents.id, id)).limit(1);
  return result[0];
}

export async function deleteDocument(id: number) {
  if (!db) throw new Error("DB unavailable");
  await db.delete(documents).where(eq(documents.id, id));
}

// ─── Unread conversation previews (for dashboard feed) ────────────────────────
export async function getUnreadConversationPreviews(userId: number) {
  if (!db) return [];
  // Get all unread messages sent TO this user
  const msgs = await db
    .select({
      id: directMessages.id,
      fromUserId: directMessages.fromUserId,
      body: directMessages.body,
      createdAt: directMessages.createdAt,
    })
    .from(directMessages)
    .where(
      and(
        eq(directMessages.toUserId, userId),
        sql`readAt IS NULL`
      )
    )
    .orderBy(desc(directMessages.createdAt));
  // Deduplicate by sender — keep only the most recent unread per sender
  const seen = new Set<number>();
  const previews: typeof msgs = [];
  for (const msg of msgs) {
    if (!seen.has(msg.fromUserId)) {
      seen.add(msg.fromUserId);
      previews.push(msg);
    }
  }
  return previews.slice(0, 5);
}

// ─── Member Invites ─────────────────────────────────────────────────────────

export async function createInviteToken(data: {
  token: string;
  email: string;
  note?: string;
  createdBy: number;
  expiresAt: Date;
}) {
  if (!db) throw new Error("DB unavailable");
  await db.insert(inviteTokens).values({ token: data.token, email: data.email, note: data.note, createdBy: data.createdBy, expiresAt: data.expiresAt });
  const [row] = await db.select().from(inviteTokens).where(eq(inviteTokens.token, data.token));
  return row;
}

export async function getInviteByToken(token: string) {
  if (!db) throw new Error("DB unavailable");
  const [row] = await db.select().from(inviteTokens).where(eq(inviteTokens.token, token));
  return row ?? null;
}

/**
 * A live invitation for this address: sent, not used, not expired.
 *
 * Being invited and having an account are different things, and the gap
 * between them was invisible. An invite writes a token and sends two emails;
 * it creates no user row. So somebody could accept the invite, get the code,
 * enter it, and still not exist as a member — and when they then asked for a
 * password reset, /api/auth/forgot looked for a user, found none, sent
 * nothing, and told them a link was on its way. It answers the same way for a
 * stranger as for a member on purpose, so the form cannot be used to find out
 * who is in the choir; the cost was that a member stuck mid-invite got the
 * same silence. This is what lets that request do the right thing instead:
 * send the invitation again, which is the link they actually need.
 *
 * Newest first, because an admin who invites the same person twice means the
 * second one.
 */
export async function getLiveInviteByEmail(email: string) {
  if (!db) throw new Error("DB unavailable");
  const [row] = await db
    .select()
    .from(inviteTokens)
    .where(
      and(
        sql`lower(trim(${inviteTokens.email})) = ${email.toLowerCase().trim()}`,
        isNull(inviteTokens.usedAt),
        gt(inviteTokens.expiresAt, new Date()),
      ),
    )
    .orderBy(desc(inviteTokens.createdAt))
    .limit(1);
  return row ?? null;
}

/** Note that the invitation email has just been sent again. */
export async function markInviteResent(token: string) {
  if (!db) throw new Error("DB unavailable");
  await db
    .update(inviteTokens)
    .set({ lastResentAt: new Date() })
    .where(eq(inviteTokens.token, token));
}

export async function markInviteUsed(token: string, userId: number) {
  if (!db) throw new Error("DB unavailable");
  await db
    .update(inviteTokens)
    .set({ usedAt: new Date(), usedBy: userId })
    .where(eq(inviteTokens.token, token));
}

export async function markInviteEmailVerified(token: string) {
  if (!db) throw new Error("DB unavailable");
  await db
    .update(inviteTokens)
    .set({ emailVerifiedAt: new Date() })
    .where(eq(inviteTokens.token, token));
}

export async function saveInviteOtp(token: string, code: string, expiresAt: Date) {
  if (!db) throw new Error("DB unavailable");
  await db
    .update(inviteTokens)
    .set({ emailVerificationCode: code, codeExpiresAt: expiresAt })
    .where(eq(inviteTokens.token, token));
}

export async function listInvites(createdBy?: number) {
  if (!db) throw new Error("DB unavailable");
  const rows = createdBy
    ? await db.select().from(inviteTokens).where(eq(inviteTokens.createdBy, createdBy)).orderBy(desc(inviteTokens.createdAt))
    : await db.select().from(inviteTokens).orderBy(desc(inviteTokens.createdAt));
  return rows;
}

// ─── Group Conversations (multi-person DMs) ────────────────────────────────────

/** Create a new conversation with a set of participant user IDs (including the creator). */
export async function createGroupConversation(
  createdBy: number,
  participantIds: number[], // must include createdBy
  name?: string
) {
  if (!db) throw new Error("DB unavailable");

  // Insert the conversation row
  await db.insert(conversations).values({ createdBy, name: name ?? null });
  const [conv] = await db
    .select()
    .from(conversations)
    .orderBy(desc(conversations.id))
    .limit(1);

  // Insert all participants (deduplicated)
  const uniqueIds = Array.from(new Set(participantIds));
  await db.insert(conversationParticipants).values(
    uniqueIds.map((userId) => ({ conversationId: conv.id, userId }))
  );

  return conv;
}

/** Get all conversations a user participates in, with latest message preview. */
export async function getGroupConversationsForUser(userId: number) {
  if (!db) return [];

  // Get conversation IDs where this user is a participant
  const participations = await db
    .select({ conversationId: conversationParticipants.conversationId })
    .from(conversationParticipants)
    .where(eq(conversationParticipants.userId, userId));

  if (participations.length === 0) return [];
  const convIds = participations.map((p) => p.conversationId);

  // For each conversation, get the conversation row + participants + latest message
  const results = [];
  for (const convId of convIds) {
    const [conv] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, convId));
    if (!conv) continue;

    const participants = await db
      .select({ userId: conversationParticipants.userId, name: users.name, firstName: users.firstName, lastName: users.lastName, email: users.email, avatarUrl: users.avatarUrl })
      .from(conversationParticipants)
      .innerJoin(users, eq(users.id, conversationParticipants.userId))
      .where(eq(conversationParticipants.conversationId, convId));

    const [latestMsg] = await db
      .select()
      .from(conversationMessages)
      .where(eq(conversationMessages.conversationId, convId))
      .orderBy(desc(conversationMessages.id))
      .limit(1);

    results.push({ ...conv, participants, latestMsg: latestMsg ?? null });
  }

  // Sort by latest message time descending
  results.sort((a, b) => {
    const ta = a.latestMsg?.createdAt?.getTime() ?? a.createdAt.getTime();
    const tb = b.latestMsg?.createdAt?.getTime() ?? b.createdAt.getTime();
    return tb - ta;
  });

  return results;
}

/** Get all messages in a conversation (for participants only). */
export async function getGroupConversationMessages(conversationId: number) {
  if (!db) return [];
  return db
    .select({
      id: conversationMessages.id,
      conversationId: conversationMessages.conversationId,
      fromUserId: conversationMessages.fromUserId,
      body: conversationMessages.body,
      createdAt: conversationMessages.createdAt,
      senderName: users.name,
      senderFirstName: users.firstName,
      senderLastName: users.lastName,
      senderAvatar: users.avatarUrl,
    })
    .from(conversationMessages)
    .innerJoin(users, eq(users.id, conversationMessages.fromUserId))
    .where(eq(conversationMessages.conversationId, conversationId))
    .orderBy(conversationMessages.createdAt);
}

/** Send a message to a group conversation. */
export async function sendGroupConversationMessage(
  conversationId: number,
  fromUserId: number,
  body: string
) {
  if (!db) throw new Error("DB unavailable");

  // Asked before the insert, so this message does not find itself.
  const [recent] = await db
    .select({ id: conversationMessages.id })
    .from(conversationMessages)
    .where(and(
      eq(conversationMessages.conversationId, conversationId),
      eq(conversationMessages.fromUserId, fromUserId),
      sql`${conversationMessages.createdAt} > DATE_SUB(now(), INTERVAL ${sql.raw(String(CHAT_QUIET_MINUTES))} MINUTE)`,
    ))
    .limit(1);

  await db.insert(conversationMessages).values({ conversationId, fromUserId, body });
  // Update conversation updatedAt
  await db
    .update(conversations)
    .set({ updatedAt: new Date() })
    .where(eq(conversations.id, conversationId));
  const [msg] = await db
    .select()
    .from(conversationMessages)
    .orderBy(desc(conversationMessages.id))
    .limit(1);

  const [conv] = await db
    .select({ name: conversations.name })
    .from(conversations)
    .where(eq(conversations.id, conversationId))
    .limit(1);
  const participants = await db
    .select({ userId: conversationParticipants.userId })
    .from(conversationParticipants)
    .where(eq(conversationParticipants.conversationId, conversationId));

  // A conversation name is optional, and most are unnamed. "Andy McLucas in
  // a group chat" is clumsy but true; a title saying "in null" is neither.
  void notifyChatMessage({
    fromUserId,
    recipientIds: participants.map((p) => p.userId),
    body,
    source: conv?.name?.trim() || "a group chat",
    isGroup: true,
    alreadyNotifiedRecently: Boolean(recent),
  });

  return msg;
}

/** Check if a user is a participant in a conversation. */
export async function isConversationParticipant(conversationId: number, userId: number) {
  if (!db) return false;
  const [row] = await db
    .select()
    .from(conversationParticipants)
    .where(
      and(
        eq(conversationParticipants.conversationId, conversationId),
        eq(conversationParticipants.userId, userId)
      )
    );
  return !!row;
}

// ─── Attendance History (member-facing) ──────────────────────────────────────

/** Returns all sessions a user attended, ordered newest first. */
export async function getAttendanceHistoryForUser(userId: number) {
  if (!db) return [];
  return db
    .select({
      id: attendance.id,
      sessionId: attendance.sessionId,
      sessionTitle: sessions.title,
      sessionDate: sessions.sessionDate,
      sessionType: attendance.sessionType,
      passUsed: attendance.passUsed,
      markedAt: attendance.markedAt,
    })
    .from(attendance)
    .leftJoin(sessions, eq(attendance.sessionId, sessions.id))
    .where(and(eq(attendance.userId, userId), eq(attendance.attended, true)))
    .orderBy(desc(sessions.sessionDate));
}

// ─── BVC Shop ────────────────────────────────────────────────────────────────

export async function listShopProducts(includeInactive = false) {
  if (!db) return [];
  const rows = await db
    .select()
    .from(shopProducts)
    .orderBy(desc(shopProducts.createdAt));
  return includeInactive ? rows : rows.filter((p) => p.isActive);
}

export async function getShopProductWithVariants(productId: number) {
  if (!db) return null;
  const [product] = await db.select().from(shopProducts).where(eq(shopProducts.id, productId));
  if (!product) return null;
  const variants = await db
    .select()
    .from(shopProductVariants)
    .where(eq(shopProductVariants.productId, productId));
  return { ...product, variants };
}

export async function createShopProduct(data: {
  name: string;
  description?: string;
  imageKey?: string;
  imageUrl?: string;
  priceCents: number;
  category: string;
  stock: number;
  createdBy: number;
}) {
  if (!db) throw new Error("DB unavailable");
  const [result] = await db.insert(shopProducts).values({
    name: data.name,
    description: data.description ?? null,
    imageKey: data.imageKey ?? null,
    imageUrl: data.imageUrl ?? null,
    priceCents: data.priceCents,
    category: data.category,
    stock: data.stock,
    createdBy: data.createdBy,
  });
  return result;
}

export async function updateShopProduct(
  id: number,
  data: Partial<{
    name: string;
    description: string;
    imageKey: string;
    imageUrl: string;
    priceCents: number;
    category: string;
    isActive: boolean;
    stock: number;
  }>
) {
  if (!db) throw new Error("DB unavailable");
  await db.update(shopProducts).set(data).where(eq(shopProducts.id, id));
}

export async function deleteShopProduct(id: number) {
  if (!db) throw new Error("DB unavailable");
  await db.delete(shopProductVariants).where(eq(shopProductVariants.productId, id));
  await db.delete(shopProducts).where(eq(shopProducts.id, id));
}

export async function setShopProductVariants(productId: number, variants: { label: string; stock: number }[]) {
  if (!db) throw new Error("DB unavailable");
  await db.delete(shopProductVariants).where(eq(shopProductVariants.productId, productId));
  if (variants.length > 0) {
    await db.insert(shopProductVariants).values(variants.map((v) => ({ productId, label: v.label, stock: v.stock })));
  }
}

export async function createShopOrder(data: {
  userId: number;
  stripeSessionId?: string;
  paymentSessionId?: string;
  totalCents: number;
  items: { productId: number; variantId?: number; quantity: number; priceCents: number; productName: string; variantLabel?: string }[];
}) {
  if (!db) throw new Error("DB unavailable");
  const sessionId = data.paymentSessionId ?? data.stripeSessionId ?? null;
  const [result] = await db.insert(shopOrders).values({
    userId: data.userId,
    stripeSessionId: sessionId,
    totalCents: data.totalCents,
    status: "pending",
  });
  const orderId = (result as any).insertId as number;
  if (data.items.length > 0) {
    await db.insert(shopOrderItems).values(
      data.items.map((item) => ({
        orderId,
        productId: item.productId,
        variantId: item.variantId ?? null,
        quantity: item.quantity,
        priceCents: item.priceCents,
        productName: item.productName,
        variantLabel: item.variantLabel ?? null,
      }))
    );
  }
  return orderId;
}

export async function markShopOrderPaid(stripeSessionId: string) {
  if (!db) return;
  await db.update(shopOrders).set({ status: "paid" }).where(eq(shopOrders.stripeSessionId, stripeSessionId));
}

export async function getShopOrdersByUser(userId: number) {
  if (!db) return [];
  const orders = await db
    .select()
    .from(shopOrders)
    .where(eq(shopOrders.userId, userId))
    .orderBy(desc(shopOrders.createdAt));
  const result = [];
  for (const order of orders) {
    const items = await db
      .select()
      .from(shopOrderItems)
      .where(eq(shopOrderItems.orderId, order.id));
    result.push({ ...order, items });
  }
  return result;
}

export async function getAllShopOrders() {
  if (!db) return [];
  const orders = await db
    .select({
      id: shopOrders.id,
      userId: shopOrders.userId,
      stripeSessionId: shopOrders.stripeSessionId,
      status: shopOrders.status,
      totalCents: shopOrders.totalCents,
      createdAt: shopOrders.createdAt,
      userName: users.name,
      userFirstName: users.firstName,
      userLastName: users.lastName,
      userEmail: users.email,
    })
    .from(shopOrders)
    .leftJoin(users, eq(shopOrders.userId, users.id))
    .orderBy(desc(shopOrders.createdAt));
  const result = [];
  for (const order of orders) {
    const items = await db
      .select()
      .from(shopOrderItems)
      .where(eq(shopOrderItems.orderId, order.id));
    result.push({ ...order, items });
  }
  return result;
}

// ─── Rehearsal Recordings ─────────────────────────────────────────────────────

/** List all recordings with session info — admin only */
export async function listAllRehearsalRecordings() {
  if (!db) return [];
  return db
    .select({
      id: rehearsalRecordings.id,
      sessionId: rehearsalRecordings.sessionId,
      title: rehearsalRecordings.title,
      description: rehearsalRecordings.description,
      fileKey: rehearsalRecordings.fileKey,
      fileUrl: rehearsalRecordings.fileUrl,
      durationSeconds: rehearsalRecordings.durationSeconds,
      uploadedBy: rehearsalRecordings.uploadedBy,
      createdAt: rehearsalRecordings.createdAt,
      sessionTitle: sessions.title,
      sessionDate: sessions.sessionDate,
    })
    .from(rehearsalRecordings)
    .leftJoin(sessions, eq(rehearsalRecordings.sessionId, sessions.id))
    .orderBy(desc(rehearsalRecordings.createdAt));
}

/** List recordings accessible to a specific user (attended the session) */
export async function listAccessibleRehearsalRecordings(userId: number) {
  if (!db) return [];
  // Get session IDs where this user was marked as attended
  const attendedRows = await db
    .select({ sessionId: attendance.sessionId })
    .from(attendance)
    .where(and(eq(attendance.userId, userId), eq(attendance.attended, true)));
  const attendedSessionIds = attendedRows.map((r) => r.sessionId);
  if (attendedSessionIds.length === 0) return [];
  return db
    .select({
      id: rehearsalRecordings.id,
      sessionId: rehearsalRecordings.sessionId,
      title: rehearsalRecordings.title,
      description: rehearsalRecordings.description,
      fileUrl: rehearsalRecordings.fileUrl,
      durationSeconds: rehearsalRecordings.durationSeconds,
      createdAt: rehearsalRecordings.createdAt,
      sessionTitle: sessions.title,
      sessionDate: sessions.sessionDate,
    })
    .from(rehearsalRecordings)
    .leftJoin(sessions, eq(rehearsalRecordings.sessionId, sessions.id))
    .where(sql`${rehearsalRecordings.sessionId} IN (${sql.join(attendedSessionIds.map((id) => sql`${id}`), sql`, `)})`)
    .orderBy(desc(rehearsalRecordings.createdAt));
}

export async function createRehearsalRecording(data: {
  sessionId: number;
  title: string;
  description?: string;
  fileKey: string;
  fileUrl: string;
  durationSeconds?: number;
  uploadedBy: number;
}) {
  if (!db) throw new Error("Database unavailable while saving recording metadata");
  const [result] = await db.insert(rehearsalRecordings).values(data);
  const insertedId = Number(result.insertId);
  const savedRows = await db
    .select()
    .from(rehearsalRecordings)
    .where(eq(rehearsalRecordings.id, insertedId))
    .limit(1);
  return savedRows[0] ?? null;
}

export async function deleteRehearsalRecording(id: number) {
  if (!db) return;
  await db.delete(rehearsalRecordings).where(eq(rehearsalRecordings.id, id));
}

// ─── Dashboard: Expired Passes ────────────────────────────────────────────────

/**
 * Returns members who have an active pass with 0 remaining sessions.
 * These members need to purchase or be assigned a new pass.
 */
export async function getExpiredPasses() {
  const members = await getAllMembers();
  return members
    .filter((member) => member.remainingSessions === 0)
    .map(({ id, name, firstName, lastName, email, totalSessions, remainingSessions }) => ({
      userId: id,
      name,
      firstName,
      lastName,
      email,
      totalSessions: totalSessions ?? 0,
      remainingSessions: remainingSessions ?? 0,
    }));
}

export async function getLowPasses() {
  const members = await getAllMembers();
  return members
    .filter((member) => (member.remainingSessions ?? 0) > 0 && (member.remainingSessions ?? 0) <= 2)
    .map(({ id, name, firstName, lastName, email, totalSessions, remainingSessions }) => ({
      userId: id,
      name,
      firstName,
      lastName,
      email,
      totalSessions: totalSessions ?? 0,
      remainingSessions: remainingSessions ?? 0,
    }))
    .sort((a, b) => a.remainingSessions - b.remainingSessions);
}

// ─── Dashboard: Last Session Income ──────────────────────────────────────────────

/**
 * Estimates income from the most recent session.
 * - Single-session attendees: singleCount × $16.00 (1600 cents)
 * - Pass attendees: each deduction is worth their pass cost ÷ totalSessions
 *   (simplified: 10-pass = $14/session, 5-pass = $15/session, single = $16)
 *
 * For simplicity we use the flat per-session rates from products.ts:
 *   10-pass → $14.00/session, 5-pass → $15.00/session, single → $16.00/session
 *
 * Returns { totalCents, singleCents, passCents, singleCount, passCount, complimentaryCount }
 */
export async function getLastSessionIncome() {
  if (!db) return null;

  // Same rule as the attendance card beside it: the rehearsal that has
  // happened. The money window already ends at the start of the NEXT
  // rehearsal's Brisbane day, so a pass bought on the afternoon of a
  // rehearsal belongs to that night and is not swept into last week's total
  // while it waits.
  const sess = await getLastFinishedSession();
  if (!sess) return null;

  // Format session date as YYYY-MM-DD (local AEST) for Square date-range query
  const d = new Date(sess.sessionDate);
  const pad = (n: number) => String(n).padStart(2, "0");
  const sessionDateStr = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

  // The NEXT rehearsal, if one has been created. Money belongs to the
  // rehearsal it was taken at and is entered on the night or the days after,
  // so the window runs forward from this session up to the next one — not
  // backwards from it.
  const next = await db
    .select({ sessionDate: sessions.sessionDate })
    .from(sessions)
    .where(sql`${sessions.sessionDate} > ${sess.sessionDate}`)
    .orderBy(sessions.sessionDate)
    .limit(1);

  // Cash and EFTPOS taken at a rehearsal get typed in afterwards, usually the
  // next morning — "that money should always land Tuesday or Wednesday". The
  // old query matched DATE(createdAt) against the session date exactly, so a
  // Wednesday entry belonged to nothing and showed as $0.00 against the night
  // it was actually taken.
  //
  // Rows written from 14 October 2026 carry sessionId and need no guessing.
  // Everything older is matched by date instead: on the rehearsal day or
  // after it, and before the next rehearsal. Brisbane days on both sides — the
  // database keeps UTC and Brisbane is UTC+10, so a 7am Wednesday entry is
  // still Tuesday in UTC and a raw comparison puts it on the wrong day.
  const bris = (col: unknown) => sql`DATE(DATE_ADD(${col}, INTERVAL 10 HOUR))`;
  const belongsHere = next.length
    ? sql`(${passOrders.sessionId} = ${sess.id}
            OR (${passOrders.sessionId} IS NULL
                AND ${bris(passOrders.createdAt)} >= ${bris(sess.sessionDate)}
                AND ${bris(passOrders.createdAt)} < ${bris(next[0].sessionDate)}))`
    : sql`(${passOrders.sessionId} = ${sess.id}
            OR (${passOrders.sessionId} IS NULL
                AND ${bris(passOrders.createdAt)} >= ${bris(sess.sessionDate)}))`;

  const allOrders = await db
    .select({
      id: passOrders.id,
      userId: passOrders.userId,
      passType: passOrders.passType,
      sessionCount: passOrders.sessionCount,
      amountCents: passOrders.amountCents,
      paymentMethod: passOrders.paymentMethod,
      paymentChannel: passOrders.paymentChannel,
      notes: passOrders.notes,
      createdAt: passOrders.createdAt,
      userName: users.name,
      userFirstName: users.firstName,
      userLastName: users.lastName,
      userEmail: users.email,
    })
    .from(passOrders)
    .leftJoin(users, eq(passOrders.userId, users.id))
    .where(and(eq(passOrders.status, "paid"), belongsHere))
    .orderBy(desc(passOrders.createdAt));

  // Split into cash/EFTPOS and complimentary (Square payments come from Square API directly)
  const cashOrders = allOrders.filter((o) => o.paymentMethod === "cash");
  const compOrders = allOrders.filter((o) => o.paymentMethod === "complimentary");
  const cashTotalCents = cashOrders.reduce((sum, o) => sum + (o.amountCents ?? 0), 0);

  return {
    sessionId: sess.id,
    sessionTitle: sess.title,
    sessionDate: sess.sessionDate,
    sessionDateStr,
    cashOrders: cashOrders.map((o) => ({
      id: o.id,
      userId: o.userId,
      passType: o.passType,
      sessionCount: o.sessionCount,
      amountCents: o.amountCents,
      paymentMethod: o.paymentMethod as string,
      paymentChannel: o.paymentChannel,
      notes: o.notes,
      createdAt: o.createdAt,
      userName: o.userName,
      userEmail: o.userEmail,
      userFirstName: o.userFirstName,
      userLastName: o.userLastName,
    })),
    compOrders: compOrders.map((o) => ({
      id: o.id,
      userId: o.userId,
      passType: o.passType,
      sessionCount: o.sessionCount,
      amountCents: o.amountCents,
      paymentMethod: o.paymentMethod as string,
      paymentChannel: o.paymentChannel,
      notes: o.notes,
      createdAt: o.createdAt,
      userName: o.userName,
      userEmail: o.userEmail,
      userFirstName: o.userFirstName,
      userLastName: o.userLastName,
    })),
    cashTotalCents,
  };
}

/**
 * How many members have got into the new platform, and how many there are to
 * get in. A password can only be set here, so it is the one unambiguous marker
 * of having arrived — lastSignedIn carries values across from the Manus import
 * and says nothing about this site. The denominator excludes the denied rows,
 * which are stray public sign-ups rather than members.
 */
export async function countMembersSignedIn() {
  if (!db) return { signedIn: 0, total: 0 };
  const [row] = await db
    .select({
      signedIn: sql<number>`sum(passwordHash IS NOT NULL AND passwordHash <> '')`,
      total: sql<number>`count(*)`,
    })
    .from(users)
    .where(and(ne(users.status, "pending"), ne(users.status, "denied")));
  return { signedIn: Number(row?.signedIn ?? 0), total: Number(row?.total ?? 0) };
}

// ─── Dashboard: Week-on-week income ──────────────────────────────────────────

/**
 * Money actually received, totalled per week, for the admin dashboard chart.
 *
 * Only `paid` rows count. The pending total is returned alongside as a single
 * figure rather than being bucketed into the weeks, because a pending order is
 * not income and drawing it as though it were would overstate every week it
 * appeared in — there is $3,090 of it, most of one member's double-clicked
 * checkout (see docs/migration-status.md).
 *
 * WEEKS ARE BRISBANE WEEKS, MONDAY TO SUNDAY. Timestamps are stored in UTC, so
 * a Monday-morning payment in Bundaberg belongs to the week that, in UTC, had
 * not started yet. Queensland does not observe daylight saving, so a flat +10
 * is exactly right all year and needs none of MySQL's timezone tables — which
 * TiDB may not have loaded, making CONVERT_TZ return NULL rather than fail.
 *
 * The bucketing is done in SQL and returned as a 'YYYY-MM-DD' string on
 * purpose. This connection sets neither `timezone` nor `dateStrings`, so
 * mysql2 would parse a date column using the Node process's own timezone —
 * which is UTC on Cloud Run today, and a silent one-day shift the moment that
 * is not true. A string cannot be misparsed.
 */
export async function getWeeklyIncome(weeks = 12) {
  const empty = { weeks: [] as { weekStart: string; cents: number }[], pendingCents: 0 };
  if (!db) return empty;

  // WEEKDAY() is 0 for Monday, so subtracting it lands on that week's Monday.
  // Typed as SQL<string> so the grouped column is a string on the way out
  // rather than `unknown`; sql.raw() alone carries no type. The column name is
  // a literal from the two call sites below, never input.
  const weekStart = (column: string) => sql<string>`
    DATE_FORMAT(DATE_SUB(DATE_ADD(${sql.raw(column)}, INTERVAL 10 HOUR),
      INTERVAL WEEKDAY(DATE_ADD(${sql.raw(column)}, INTERVAL 10 HOUR)) DAY), '%Y-%m-%d')`;

  const [passRows, shopRows, pending] = await Promise.all([
    db
      .select({ weekStart: weekStart("createdAt"), cents: sql<number>`sum(amountCents)` })
      .from(passOrders)
      .where(eq(passOrders.status, "paid"))
      .groupBy(weekStart("createdAt")),
    db
      .select({ weekStart: weekStart("createdAt"), cents: sql<number>`sum(totalCents)` })
      .from(shopOrders)
      .where(eq(shopOrders.status, "paid"))
      .groupBy(weekStart("createdAt")),
    db
      .select({ cents: sql<number>`sum(amountCents)` })
      .from(passOrders)
      .where(eq(passOrders.status, "pending")),
  ]);

  // Passes and shop sales are both just money in, so they add into one bar.
  // Keeping them apart would need a second series and a legend to answer a
  // question nobody asked: there are two shop orders in the table's history.
  const byWeek = new Map<string, number>();
  for (const row of [...passRows, ...shopRows]) {
    if (!row.weekStart) continue;
    byWeek.set(row.weekStart, (byWeek.get(row.weekStart) ?? 0) + Number(row.cents ?? 0));
  }

  // Every week in the window appears, including the empty ones. Skipping a week
  // with no income would draw a continuous run of good weeks and hide the
  // quiet one in the middle, which is the opposite of the truth.
  const now = new Date(Date.now() + 10 * 60 * 60 * 1000); // Brisbane "today"
  const monday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7)); // Sunday is 0
  const out: { weekStart: string; cents: number }[] = [];
  for (let i = weeks - 1; i >= 0; i--) {
    const d = new Date(monday);
    d.setUTCDate(d.getUTCDate() - i * 7);
    const key = d.toISOString().slice(0, 10);
    out.push({ weekStart: key, cents: byWeek.get(key) ?? 0 });
  }

  return { weeks: out, pendingCents: Number(pending[0]?.cents ?? 0) };
}

// ─── Rehearsal Recording Access ───────────────────────────────────────────────

/**
 * Update a live stream's recording URL (admin only).
 */
export async function setLiveStreamRecordingUrl(streamId: number, recordingUrl: string | null) {
  if (!db) return;
  await db.update(liveStreams).set({ recordingUrl } as Record<string, unknown>).where(eq(liveStreams.id, streamId));
}

/**
 * Check whether a user has access to a past rehearsal recording.
 * Returns { hasAccess: boolean, reason: 'attended' | 'livestream' | 'pass' | 'none' }
 *
 * Free access is granted if:
 *   1. The user was marked as attended (in-person) for the session on the same date as the stream.
 *   2. The user already has a liveStreamAccess row for this stream (joined the live stream).
 * Pass-based access is granted if there is a rehearsalRecordingAccess row.
 */
export async function getRecordingAccessStatus(streamId: number, userId: number) {
  if (!db) return { hasAccess: false, reason: "none" as const };

  // 1. Check liveStreamAccess (joined the live stream)
  const lsaRows = await db
    .select({ id: liveStreamAccess.id })
    .from(liveStreamAccess)
    .where(and(eq(liveStreamAccess.streamId, streamId), eq(liveStreamAccess.userId, userId)))
    .limit(1);
  if (lsaRows.length > 0) return { hasAccess: true, reason: "livestream" as const };

  // 2. Check attendance on the same date as the stream
  const streamRows = await db.select().from(liveStreams).where(eq(liveStreams.id, streamId)).limit(1);
  if (streamRows.length > 0) {
    const streamDate = streamRows[0].scheduledAt;
    // Find sessions on the same calendar date
    const dateStr = streamDate.toISOString().slice(0, 10); // YYYY-MM-DD
    const sessionRows = await db
      .select({ id: sessions.id })
      .from(sessions)
      .where(sql`DATE(${sessions.sessionDate}) = ${dateStr}`);
    if (sessionRows.length > 0) {
      const sessionIds = sessionRows.map((s) => s.id);
      const attRows = await db
        .select({ id: attendance.id })
        .from(attendance)
        .where(
          and(
            eq(attendance.userId, userId),
            eq(attendance.attended, true),
            sql`${attendance.sessionId} IN (${sql.join(sessionIds.map((id) => sql`${id}`), sql`, `)})`
          )
        )
        .limit(1);
      if (attRows.length > 0) return { hasAccess: true, reason: "attended" as const };
    }
  }

  // 3. Check rehearsalRecordingAccess (unlocked via pass)
  const rraRows = await db
    .select({ id: rehearsalRecordingAccess.id })
    .from(rehearsalRecordingAccess)
    .where(and(eq(rehearsalRecordingAccess.streamId, streamId), eq(rehearsalRecordingAccess.userId, userId)))
    .limit(1);
  if (rraRows.length > 0) return { hasAccess: true, reason: "pass" as const };

  return { hasAccess: false, reason: "none" as const };
}

/**
 * Grant recording access via pass deduction.
 */
export async function grantRecordingAccessWithPass(streamId: number, userId: number) {
  if (!db) throw new Error("DB unavailable");
  await db.insert(rehearsalRecordingAccess).values({ streamId, userId, accessType: "pass" });
}

/**
 * Get the full recording access list for a stream (admin view).
 */
export async function getRecordingAccessList(streamId: number) {
  if (!db) return [];
  return db
    .select({
      id: rehearsalRecordingAccess.id,
      streamId: rehearsalRecordingAccess.streamId,
      userId: rehearsalRecordingAccess.userId,
      accessType: rehearsalRecordingAccess.accessType,
      grantedAt: rehearsalRecordingAccess.grantedAt,
      userName: users.name,
      userFirstName: users.firstName,
      userLastName: users.lastName,
      userEmail: users.email,
    })
    .from(rehearsalRecordingAccess)
    .leftJoin(users, eq(rehearsalRecordingAccess.userId, users.id))
    .where(eq(rehearsalRecordingAccess.streamId, streamId))
    .orderBy(desc(rehearsalRecordingAccess.grantedAt));
}

// ─── Gallery ──────────────────────────────────────────────────────────────────

export async function createGalleryPost(data: {
  userId: number;
  imageUrl: string;
  imageKey: string;
  caption?: string | null;
  status: "pending" | "approved";
}) {
  if (!db) return null;
  const [result] = await db.insert(galleryPosts).values(data);
  return result;
}

export async function insertGalleryMedia(items: {
  postId: number;
  mediaUrl: string;
  mediaKey: string;
  mimeType: string;
  sortOrder: number;
}[]) {
  if (!db || items.length === 0) return;
  await db.insert(galleryMedia).values(items);
}

export async function listApprovedGalleryPosts(currentUserId: number) {
  if (!db) return [];
  const posts = await db
    .select({
      id: galleryPosts.id,
      userId: galleryPosts.userId,
      imageUrl: galleryPosts.imageUrl,
      imageKey: galleryPosts.imageKey,
      caption: galleryPosts.caption,
      status: galleryPosts.status,
      createdAt: galleryPosts.createdAt,
      userName: users.name,
      userFirstName: users.firstName,
      userLastName: users.lastName,
      userAvatarUrl: users.avatarUrl,
    })
    .from(galleryPosts)
    .leftJoin(users, eq(galleryPosts.userId, users.id))
    .where(eq(galleryPosts.status, "approved"))
    .orderBy(desc(galleryPosts.createdAt));

  // Attach reaction counts + current user reaction + comment count
  const postIds = posts.map((p) => p.id);
  if (postIds.length === 0) return [];

  const reactions = await db
    .select({
      postId: galleryReactions.postId,
      type: galleryReactions.type,
      userId: galleryReactions.userId,
    })
    .from(galleryReactions)
    .where(inArray(galleryReactions.postId, postIds));

  const comments = await db
    .select({ postId: galleryComments.postId })
    .from(galleryComments)
    .where(inArray(galleryComments.postId, postIds));

  // Fetch all media items for these posts
  const mediaRows = await db
    .select({
      id: galleryMedia.id,
      postId: galleryMedia.postId,
      mediaUrl: galleryMedia.mediaUrl,
      mediaKey: galleryMedia.mediaKey,
      mimeType: galleryMedia.mimeType,
      sortOrder: galleryMedia.sortOrder,
    })
    .from(galleryMedia)
    .where(inArray(galleryMedia.postId, postIds))
    .orderBy(galleryMedia.sortOrder);

  return posts.map((p) => {
    const postReactions = reactions.filter((r) => r.postId === p.id);
    const likeCount = postReactions.filter((r) => r.type === "like").length;
    const loveCount = postReactions.filter((r) => r.type === "love").length;
    const myReaction = postReactions.find((r) => r.userId === currentUserId)?.type ?? null;
    const commentCount = comments.filter((c) => c.postId === p.id).length;
    const media = mediaRows.filter((m) => m.postId === p.id);
    return { ...p, likeCount, loveCount, myReaction, commentCount, media };
  });
}

export async function listPendingGalleryPosts() {
  if (!db) return [];
  return db
    .select({
      id: galleryPosts.id,
      userId: galleryPosts.userId,
      imageUrl: galleryPosts.imageUrl,
      imageKey: galleryPosts.imageKey,
      caption: galleryPosts.caption,
      status: galleryPosts.status,
      createdAt: galleryPosts.createdAt,
      userName: users.name,
      userFirstName: users.firstName,
      userLastName: users.lastName,
      userAvatarUrl: users.avatarUrl,
    })
    .from(galleryPosts)
    .leftJoin(users, eq(galleryPosts.userId, users.id))
    .where(eq(galleryPosts.status, "pending"))
    .orderBy(desc(galleryPosts.createdAt));
}

export async function listMyPendingGalleryPosts(userId: number) {
  if (!db) return [];
  return db
    .select({
      id: galleryPosts.id,
      userId: galleryPosts.userId,
      imageUrl: galleryPosts.imageUrl,
      imageKey: galleryPosts.imageKey,
      caption: galleryPosts.caption,
      status: galleryPosts.status,
      createdAt: galleryPosts.createdAt,
    })
    .from(galleryPosts)
    .where(and(eq(galleryPosts.userId, userId), eq(galleryPosts.status, "pending")))
    .orderBy(desc(galleryPosts.createdAt));
}

export async function updateGalleryPostStatus(postId: number, status: "approved" | "rejected") {
  if (!db) return;
  await db.update(galleryPosts).set({ status }).where(eq(galleryPosts.id, postId));
}

export async function deleteGalleryPost(postId: number) {
  if (!db) return;
  await db.delete(galleryComments).where(eq(galleryComments.postId, postId));
  await db.delete(galleryReactions).where(eq(galleryReactions.postId, postId));
  await db.delete(galleryMedia).where(eq(galleryMedia.postId, postId));
  await db.delete(galleryPosts).where(eq(galleryPosts.id, postId));
}

export async function getGalleryPost(postId: number) {
  if (!db) return null;
  const [post] = await db.select().from(galleryPosts).where(eq(galleryPosts.id, postId));
  return post ?? null;
}

export async function upsertGalleryReaction(postId: number, userId: number, type: "like" | "love") {
  if (!db) return null;
  const [existing] = await db
    .select()
    .from(galleryReactions)
    .where(and(eq(galleryReactions.postId, postId), eq(galleryReactions.userId, userId)));

  if (existing) {
    if (existing.type === type) {
      // Toggle off
      await db.delete(galleryReactions).where(eq(galleryReactions.id, existing.id));
      return null;
    } else {
      // Switch type
      await db.update(galleryReactions).set({ type }).where(eq(galleryReactions.id, existing.id));
      return type;
    }
  } else {
    await db.insert(galleryReactions).values({ postId, userId, type });
    return type;
  }
}

export async function addGalleryComment(data: {
  postId: number;
  userId: number;
  parentId?: number | null;
  body: string;
}) {
  if (!db) return null;
  const [result] = await db.insert(galleryComments).values({
    postId: data.postId,
    userId: data.userId,
    parentId: data.parentId ?? null,
    body: data.body,
  });
  return result;
}

export async function listGalleryComments(postId: number) {
  if (!db) return [];
  return db
    .select({
      id: galleryComments.id,
      postId: galleryComments.postId,
      userId: galleryComments.userId,
      parentId: galleryComments.parentId,
      body: galleryComments.body,
      createdAt: galleryComments.createdAt,
      userName: users.name,
      userFirstName: users.firstName,
      userLastName: users.lastName,
      userAvatarUrl: users.avatarUrl,
    })
    .from(galleryComments)
    .leftJoin(users, eq(galleryComments.userId, users.id))
    .where(eq(galleryComments.postId, postId))
    .orderBy(galleryComments.createdAt);
}

export async function deleteGalleryComment(commentId: number) {
  if (!db) return;
  // Also delete any replies to this comment
  await db.delete(galleryComments).where(eq(galleryComments.parentId, commentId));
  await db.delete(galleryComments).where(eq(galleryComments.id, commentId));
}

export async function getGalleryComment(commentId: number) {
  if (!db) return null;
  const [comment] = await db.select().from(galleryComments).where(eq(galleryComments.id, commentId));
  return comment ?? null;
}

// ─── Financials ───────────────────────────────────────────────────────────────

/** A choir week runs Tuesday to Monday: rehearsal night first, not last. */
export const WEEK_STARTS_ON_TUESDAY = 2;

export type FinancialsPayment = {
  id: number;
  kind: "pass" | "shop";
  /** Brisbane date the money belongs to, YYYY-MM-DD. */
  date: string;
  channel: "cash" | "eft" | "card" | "online" | "complimentary" | "other" | "unrecorded";
  amountCents: number;
  label: string;
  memberName: string | null;
  notes: string | null;
};

export type FinancialsWeek = {
  /** Tuesday, YYYY-MM-DD. */
  weekStart: string;
  /** The Monday that closes it, YYYY-MM-DD. */
  weekEnd: string;
  /** The rehearsal that fell in this week, when there was one. */
  sessionTitle: string | null;
  cashCents: number;
  eftCents: number;
  onlineCents: number;
  otherCents: number;
  unrecordedCents: number;
  shopCents: number;
  totalCents: number;
  compCount: number;
  payments: FinancialsPayment[];
};

/**
 * Every payment, bucketed into Tuesday-to-Monday weeks.
 *
 * Three things decide which week a payment lands in, and they are not the
 * same thing:
 *
 *   the rehearsal it was taken at   when pass_orders.sessionId is set
 *   the day it was entered          otherwise
 *
 * Cash counted on the night is often typed in the next morning, so matching
 * on the day somebody opened the laptop puts Wednesday's entry in the wrong
 * place. Rows written from 14 October 2026 carry sessionId and need no
 * guessing; older ones fall back to the entry date. Brisbane on both sides —
 * the column holds UTC and Brisbane is ten hours ahead, so a 7am Wednesday
 * entry is still Tuesday in UTC.
 *
 * Channels: `cash`, `eft` and `other` come from paymentChannel, which has
 * only been asked for since 28 October 2026. A manual row from before that
 * is reported as `unrecorded` rather than guessed at — it may have been a
 * bank transfer and there is no way to tell now. `online` is Square and
 * Stripe: money that settled through a card rail without anyone typing it in.
 */
export async function getFinancials(opts: { weeks?: number } = {}) {
  if (!db) return { weeks: [] as FinancialsWeek[], firstChannelDate: null as string | null };
  const limit = Math.min(Math.max(opts.weeks ?? 16, 1), 104);

  // The Brisbane day a pass payment belongs to, and the rehearsal it names.
  const bris = sql`DATE_FORMAT(DATE_ADD(COALESCE(${sessions.sessionDate}, ${passOrders.createdAt}), INTERVAL 10 HOUR), '%Y-%m-%d')`;
  const passRows = await db
    .select({
      id: passOrders.id,
      date: bris,
      channel: passOrders.paymentChannel,
      method: passOrders.paymentMethod,
      amountCents: passOrders.amountCents,
      passType: passOrders.passType,
      notes: passOrders.notes,
      sessionTitle: sessions.title,
      userName: users.name,
      userFirstName: users.firstName,
      userLastName: users.lastName,
    })
    .from(passOrders)
    .leftJoin(users, eq(passOrders.userId, users.id))
    .leftJoin(sessions, eq(passOrders.sessionId, sessions.id))
    .where(eq(passOrders.status, "paid"));

  const shopRows = await db
    .select({
      id: shopOrders.id,
      date: sql<string>`DATE_FORMAT(DATE_ADD(${shopOrders.createdAt}, INTERVAL 10 HOUR), '%Y-%m-%d')`,
      amountCents: shopOrders.totalCents,
      userName: users.name,
      userFirstName: users.firstName,
      userLastName: users.lastName,
    })
    .from(shopOrders)
    .leftJoin(users, eq(shopOrders.userId, users.id))
    .where(eq(shopOrders.status, "paid"));

  // Which rehearsal, if any, fell in each week — the heading people recognise.
  const sessionRows = await db
    .select({
      title: sessions.title,
      date: sql<string>`DATE_FORMAT(DATE_ADD(${sessions.sessionDate}, INTERVAL 10 HOUR), '%Y-%m-%d')`,
    })
    .from(sessions);

  const [earliest] = await db
    .select({ d: sql<string | null>`MIN(DATE_FORMAT(DATE_ADD(${passOrders.createdAt}, INTERVAL 10 HOUR), '%Y-%m-%d'))` })
    .from(passOrders)
    .where(sql`${passOrders.paymentChannel} IS NOT NULL`);

  const named = (first: string | null, last: string | null, name: string | null) =>
    `${first ?? ""} ${last ?? ""}`.trim() || name || null;

  const weeks = new Map<string, FinancialsWeek>();
  const blank = (weekStart: string): FinancialsWeek => ({
    weekStart,
    weekEnd: addDays(weekStart, 6),
    sessionTitle: null,
    cashCents: 0, eftCents: 0, onlineCents: 0, otherCents: 0,
    unrecordedCents: 0, shopCents: 0, totalCents: 0, compCount: 0,
    payments: [],
  });
  const weekOf = (date: string) => {
    const key = tuesdayOf(date);
    let w = weeks.get(key);
    if (!w) weeks.set(key, (w = blank(key)));
    return w;
  };

  for (const r of passRows) {
    const date = r.date as string;
    if (!date) continue;
    const w = weekOf(date);
    const amount = r.amountCents ?? 0;

    // complimentary first: it is a grant, not income, and must never be summed
    // into a column that looks like money.
    const channel: FinancialsPayment["channel"] =
      r.method === "complimentary" || r.channel === "complimentary"
        ? "complimentary"
        : r.channel === "eft" ? "eft"
        : r.channel === "cash" ? "cash"
        : r.channel === "other" ? "other"
        : r.channel === "card" || r.method === "square" || r.method === "stripe" ? "online"
        : "unrecorded";

    if (channel === "complimentary") w.compCount += 1;
    else if (channel === "cash") { w.cashCents += amount; w.totalCents += amount; }
    else if (channel === "eft") { w.eftCents += amount; w.totalCents += amount; }
    else if (channel === "online") { w.onlineCents += amount; w.totalCents += amount; }
    else if (channel === "other") { w.otherCents += amount; w.totalCents += amount; }
    else { w.unrecordedCents += amount; w.totalCents += amount; }

    w.payments.push({
      id: r.id,
      kind: "pass",
      date,
      channel,
      amountCents: amount,
      label: r.passType,
      memberName: named(r.userFirstName, r.userLastName, r.userName),
      notes: r.notes,
    });
    if (r.sessionTitle) w.sessionTitle = r.sessionTitle;
  }

  for (const r of shopRows) {
    const date = r.date;
    if (!date) continue;
    const w = weekOf(date);
    const amount = r.amountCents ?? 0;
    w.shopCents += amount;
    w.totalCents += amount;
    w.payments.push({
      id: r.id,
      kind: "shop",
      date,
      channel: "online",
      amountCents: amount,
      label: "Shop order",
      memberName: named(r.userFirstName, r.userLastName, r.userName),
      notes: null,
    });
  }

  // A week with a rehearsal but no money still belongs in the table: "nothing
  // was taken" is a finding, and a week that silently vanishes is not.
  for (const s of sessionRows) {
    if (!s.date) continue;
    const w = weekOf(s.date);
    w.sessionTitle = s.title;
  }

  const ordered = [...weeks.values()]
    .sort((a, b) => (a.weekStart < b.weekStart ? 1 : -1))
    .slice(0, limit);
  for (const w of ordered) w.payments.sort((a, b) => (a.date < b.date ? 1 : -1));

  return { weeks: ordered, firstChannelDate: earliest?.d ?? null };
}

/** YYYY-MM-DD plus n days, without dragging a timezone into it. */
function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** The Tuesday on or before this date. */
function tuesdayOf(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  // getUTCDay: 0 Sunday … 2 Tuesday. Wednesday goes back one, Monday back six.
  const back = (d.getUTCDay() - WEEK_STARTS_ON_TUESDAY + 7) % 7;
  return addDays(date, -back);
}


/**
 * Money taken at the door for a session being used that night.
 *
 * Deliberately not recordCashPayment. That one grants the sessions it charges
 * for, which is right when somebody buys a pass and wrong here: a member
 * paying their way one night at a time has already used what they paid for by
 * the time it is typed in. Granting a session as well is how a member ends up
 * holding one more than their payments account for — the exact state found on
 * one account on 27 October 2026.
 *
 * So this records the order and attributes it to the rehearsal, and leaves
 * every balance alone.
 */
export async function recordDoorPayment(data: {
  userId: number;
  sessionId: number;
  amountCents: number;
  passType: string;
  paymentChannel: "cash" | "eft" | "card" | "other";
  adminId: number;
  notes?: string;
}) {
  if (!db) throw new Error("DB unavailable");

  // A card payment taken on the reader is counted from Square's own API, so
  // it is stored on that rail to keep it out of the cash total; everything
  // else is only in this table and has to be counted from here.
  const rail = data.paymentChannel === "card" ? "square" : "cash";

  await db.insert(passOrders).values({
    userId: data.userId,
    stripeSessionId: null,
    passType: data.passType,
    sessionCount: 0, // nothing granted — the session was used on the night
    amountCents: data.amountCents,
    currency: "aud",
    paymentMethod: rail,
    paymentChannel: data.paymentChannel,
    sessionId: data.sessionId,
    notes: data.notes ?? null,
    status: "paid",
  });

  await logActivity({
    userId: data.userId,
    actorId: data.adminId,
    action: "cash_payment",
    detail: `Paid at the door for this rehearsal: $${(data.amountCents / 100).toFixed(2)} (${data.paymentChannel}). No session granted — it was used on the night.`,
  }).catch(() => {});

  return { ok: true as const };
}


// ─── Email campaigns ─────────────────────────────────────────────────────────

/**
 * Members whose multi-session pass has run out — the people a "time to top
 * up" email is for.
 *
 * IN: active members with an email address and nothing left on any pass, who
 * have either bought a 5- or 10-pass (a paid order, by any method) or held a
 * pass of five sessions or more. The second half catches passes assigned by
 * hand and paper cards carried over from before the platform, which have no
 * order behind them but were multi-passes all the same.
 *
 * OUT: anybody who has only ever paid by the session. A single session never
 * creates a pass, so they have no pass history at all. Also out: a small
 * welcome grant of a few sessions on joining, which is not a pass they bought.
 *
 * Members who have unsubscribed are returned but flagged, so the page can say
 * how many were left out and why rather than letting them silently vanish.
 */
export async function getMultipassEmptyAudience() {
  if (!db) return [];
  const remaining = sql<number>`COALESCE((SELECT SUM(p.remainingSessions) FROM passes p WHERE p.userId = ${users.id} AND p.active = 1), 0)`;
  const boughtMulti = sql<number>`(SELECT COUNT(*) FROM pass_orders o WHERE o.userId = ${users.id} AND o.status = 'paid' AND o.passType IN ('5-pass', '10-pass'))`;
  const biggestPass = sql<number>`COALESCE((SELECT MAX(p.totalSessions) FROM passes p WHERE p.userId = ${users.id}), 0)`;
  const lastPassAt = sql<string | null>`(SELECT DATE_FORMAT(DATE_ADD(MAX(p.assignedAt), INTERVAL 10 HOUR), '%Y-%m-%d') FROM passes p WHERE p.userId = ${users.id})`;
  const lastEmailedAt = sql<string | null>`(SELECT DATE_FORMAT(DATE_ADD(MAX(r.sentAt), INTERVAL 10 HOUR), '%Y-%m-%d') FROM email_campaign_recipients r WHERE r.userId = ${users.id} AND r.status = 'sent')`;
  const optedOut = sql<number>`EXISTS (SELECT 1 FROM email_opt_outs x WHERE x.userId = ${users.id})`;

  const rows = await db
    .select({
      id: users.id,
      firstName: users.firstName,
      lastName: users.lastName,
      name: users.name,
      email: users.email,
      remaining,
      boughtMulti,
      biggestPass,
      lastPassAt,
      lastEmailedAt,
      optedOut,
    })
    .from(users)
    .where(and(
      eq(users.status, "active"),
      sql`${users.email} IS NOT NULL AND TRIM(${users.email}) <> ''`,
      sql`${remaining} = 0`,
      sql`(${boughtMulti} > 0 OR ${biggestPass} >= 5)`,
    ))
    .orderBy(users.firstName, users.lastName);

  return rows.map((r) => ({
    ...r,
    boughtMulti: Number(r.boughtMulti),
    biggestPass: Number(r.biggestPass),
    optedOut: Boolean(Number(r.optedOut)),
  }));
}

export async function createEmailCampaign(data: {
  subject: string; body: string; audience: string; createdBy: number; recipientCount: number;
}) {
  if (!db) throw new Error("DB unavailable");
  const [result] = await db.insert(emailCampaigns).values({ ...data, status: "sending" });
  return Number(result.insertId);
}

export async function recordCampaignRecipient(data: {
  campaignId: number; userId: number; email: string; status: "sent" | "failed"; error?: string;
}) {
  if (!db) return;
  await db.insert(emailCampaignRecipients).values({ ...data, error: data.error ?? null });
}

export async function finishEmailCampaign(id: number, sentCount: number, failedCount: number) {
  if (!db) return;
  await db
    .update(emailCampaigns)
    .set({ sentCount, failedCount, status: "sent", finishedAt: new Date() })
    .where(eq(emailCampaigns.id, id));
}

export async function listEmailCampaigns(limit = 20) {
  if (!db) return [];
  return db
    .select({
      id: emailCampaigns.id,
      subject: emailCampaigns.subject,
      audience: emailCampaigns.audience,
      recipientCount: emailCampaigns.recipientCount,
      sentCount: emailCampaigns.sentCount,
      failedCount: emailCampaigns.failedCount,
      status: emailCampaigns.status,
      createdAt: emailCampaigns.createdAt,
      createdByName: sql<string | null>`(SELECT COALESCE(NULLIF(TRIM(CONCAT(COALESCE(u.firstName, ''), ' ', COALESCE(u.lastName, ''))), ''), u.name) FROM users u WHERE u.id = ${emailCampaigns.createdBy})`,
    })
    .from(emailCampaigns)
    .orderBy(desc(emailCampaigns.createdAt))
    .limit(limit);
}

export async function getEmailCampaignRecipients(campaignId: number) {
  if (!db) return [];
  return db
    .select({
      userId: emailCampaignRecipients.userId,
      email: emailCampaignRecipients.email,
      status: emailCampaignRecipients.status,
      error: emailCampaignRecipients.error,
      sentAt: emailCampaignRecipients.sentAt,
      firstName: users.firstName,
      lastName: users.lastName,
      name: users.name,
    })
    .from(emailCampaignRecipients)
    .leftJoin(users, eq(users.id, emailCampaignRecipients.userId))
    .where(eq(emailCampaignRecipients.campaignId, campaignId))
    .orderBy(users.firstName, users.lastName);
}

/** Record that a member does not want campaign emails. Idempotent. */
export async function optOutOfCampaignEmail(userId: number) {
  if (!db) throw new Error("DB unavailable");
  const [existing] = await db.select({ id: emailOptOuts.id }).from(emailOptOuts).where(eq(emailOptOuts.userId, userId)).limit(1);
  if (!existing) await db.insert(emailOptOuts).values({ userId });
}

// ─── Live Square payments ────────────────────────────────────────────────────

export type PlatformMatch = {
  kind: "pass" | "shop" | "stream";
  userId: number;
  memberName: string;
  detail: string;
  status: string;
  /** How the platform learned of it: its own checkout, Square's webhook, or a person. */
  how: "checkout" | "matched" | "by hand";
};

/**
 * What the platform already holds for each Square id, payment or order.
 *
 * The platform's own checkouts store Square's ORDER id on the order row;
 * payments matched afterwards — by the webhook, or claimed from a hand entry —
 * store the PAYMENT id. Shop orders and live-stream tickets do the same in
 * either of two columns. So every id is looked for in every place, and a
 * Square payment counts as known if its payment id or its order id turns up.
 */
export async function findPlatformRecordsForSquare(ids: string[]): Promise<Map<string, PlatformMatch>> {
  const found = new Map<string, PlatformMatch>();
  const wanted = [...new Set(ids.filter(Boolean))];
  if (!db || !wanted.length) return found;

  const nameOf = (u: { firstName: string | null; lastName: string | null; name: string | null } | null, id: number) =>
    (u && ([u.firstName, u.lastName].filter(Boolean).join(" ") || u.name)) || `Member #${id}`;

  const passRows = await db
    .select({
      a: passOrders.stripeSessionId, b: passOrders.paymentSessionId, userId: passOrders.userId,
      passType: passOrders.passType, status: passOrders.status, notes: passOrders.notes, channel: passOrders.paymentChannel,
      firstName: users.firstName, lastName: users.lastName, name: users.name,
    })
    .from(passOrders)
    .leftJoin(users, eq(users.id, passOrders.userId))
    .where(sql`${passOrders.stripeSessionId} IN (${sql.join(wanted.map((w) => sql`${w}`), sql`, `)})
            OR ${passOrders.paymentSessionId} IN (${sql.join(wanted.map((w) => sql`${w}`), sql`, `)})`);
  for (const r of passRows) {
    const m: PlatformMatch = {
      kind: "pass", userId: r.userId, memberName: nameOf(r, r.userId), detail: r.passType, status: r.status,
      // Entries made by an admin always carry a payment channel (the "How did
      // they pay?" answer); the platform's checkout and the webhook never set one.
      how: r.notes?.startsWith("Matched automatically") ? "matched" : r.channel ? "by hand" : "checkout",
    };
    for (const k of [r.a, r.b]) if (k) found.set(k, m);
  }

  const shopRows = await db
    .select({ a: shopOrders.stripeSessionId, b: shopOrders.paymentSessionId, userId: shopOrders.userId, status: shopOrders.status, firstName: users.firstName, lastName: users.lastName, name: users.name })
    .from(shopOrders)
    .leftJoin(users, eq(users.id, shopOrders.userId))
    .where(sql`${shopOrders.stripeSessionId} IN (${sql.join(wanted.map((w) => sql`${w}`), sql`, `)})
            OR ${shopOrders.paymentSessionId} IN (${sql.join(wanted.map((w) => sql`${w}`), sql`, `)})`);
  for (const r of shopRows) {
    const m: PlatformMatch = { kind: "shop", userId: r.userId, memberName: nameOf(r, r.userId), detail: "Shop order", status: r.status, how: "checkout" };
    for (const k of [r.a, r.b]) if (k && !found.has(k)) found.set(k, m);
  }

  const streamRows = await db
    .select({ a: liveStreamAccess.stripeSessionId, b: liveStreamAccess.paymentSessionId, userId: liveStreamAccess.userId, firstName: users.firstName, lastName: users.lastName, name: users.name })
    .from(liveStreamAccess)
    .leftJoin(users, eq(users.id, liveStreamAccess.userId))
    .where(sql`${liveStreamAccess.stripeSessionId} IN (${sql.join(wanted.map((w) => sql`${w}`), sql`, `)})
            OR ${liveStreamAccess.paymentSessionId} IN (${sql.join(wanted.map((w) => sql`${w}`), sql`, `)})`);
  for (const r of streamRows) {
    const m: PlatformMatch = { kind: "stream", userId: r.userId, memberName: nameOf(r, r.userId), detail: "Live stream ticket", status: "paid", how: "checkout" };
    for (const k of [r.a, r.b]) if (k && !found.has(k)) found.set(k, m);
  }
  return found;
}

// ─── Not seen lately ─────────────────────────────────────────────────────────

export type NotSeenMember = {
  id: number;
  name: string;
  email: string | null;
  phone: string | null;
  remaining: number;
  lastPresent: string | null;
  timesPresent: number;
  joined: string;
  lastSignedIn: string | null;
  hasPassword: boolean;
};

/**
 * Who to ask about, by name: the same two lists as the attendancesweep audit,
 * shown inside the admin panel because the audit runs in a public log and can
 * only print initials.
 *
 *   quiet  — active, holding unused sessions, and not marked present at any of
 *            the last three rehearsals that have started. They paid to come.
 *   never  — active and never marked present at anything at all. Some never
 *            came; one holding sessions, or signing in, may be coming and not
 *            being ticked, which is how one member went four months unrecorded.
 *
 * Neither is proof of anything. A missing row looks the same whether nobody
 * ticked them or they stayed home; this says who to ask, not who is wrong.
 */
export async function getNotSeenLately(recent = 3): Promise<{ sessions: { id: number; date: string }[]; quiet: NotSeenMember[]; never: NotSeenMember[] }> {
  if (!db) return { sessions: [], quiet: [], never: [] };

  const [sessionRows] = (await db.execute(sql`
    SELECT id, DATE_FORMAT(DATE_ADD(sessionDate, INTERVAL 10 HOUR), '%Y-%m-%d') AS d
      FROM sessions WHERE sessionDate <= now()
     ORDER BY sessionDate DESC LIMIT ${recent}`)) as unknown as [{ id: number; d: string }[]];
  const ids = sessionRows.map((r) => Number(r.id));

  const memberCols = sql`
    u.id, u.firstName, u.lastName, u.name, u.email, u.phone,
    DATE_FORMAT(DATE_ADD(u.createdAt, INTERVAL 10 HOUR), '%Y-%m-%d') AS joined,
    DATE_FORMAT(DATE_ADD(u.lastSignedIn, INTERVAL 10 HOUR), '%Y-%m-%d') AS lastSignedIn,
    (u.passwordHash IS NOT NULL AND u.passwordHash <> '') AS hasPassword,
    COALESCE((SELECT SUM(p.remainingSessions) FROM passes p WHERE p.userId = u.id AND p.active = 1), 0) AS remaining,
    (SELECT DATE_FORMAT(DATE_ADD(MAX(s.sessionDate), INTERVAL 10 HOUR), '%Y-%m-%d')
       FROM attendance a JOIN sessions s ON s.id = a.sessionId
      WHERE a.userId = u.id AND a.attended = 1) AS lastPresent,
    (SELECT count(*) FROM attendance a WHERE a.userId = u.id AND a.attended = 1) AS timesPresent`;

  type Row = {
    id: number; firstName: string | null; lastName: string | null; name: string | null; email: string | null;
    phone: string | null; joined: string; lastSignedIn: string | null; hasPassword: number;
    remaining: number | string; lastPresent: string | null; timesPresent: number | string;
  };
  const shape = (r: Row): NotSeenMember => ({
    id: Number(r.id),
    name: [r.firstName, r.lastName].filter(Boolean).join(" ") || r.name || r.email || `Member #${r.id}`,
    email: r.email,
    phone: r.phone,
    remaining: Number(r.remaining),
    lastPresent: r.lastPresent,
    timesPresent: Number(r.timesPresent),
    joined: r.joined,
    lastSignedIn: r.lastSignedIn,
    hasPassword: Boolean(Number(r.hasPassword)),
  });

  const [neverRows] = (await db.execute(sql`
    SELECT ${memberCols} FROM users u
     WHERE u.status = 'active'
       AND NOT EXISTS (SELECT 1 FROM attendance a WHERE a.userId = u.id AND a.attended = 1)
     ORDER BY u.createdAt DESC`)) as unknown as [Row[]];

  let quiet: NotSeenMember[] = [];
  if (ids.length) {
    const [quietRows] = (await db.execute(sql`
      SELECT ${memberCols} FROM users u
       WHERE u.status = 'active'
         AND COALESCE((SELECT SUM(p.remainingSessions) FROM passes p WHERE p.userId = u.id AND p.active = 1), 0) > 0
         AND EXISTS (SELECT 1 FROM attendance a WHERE a.userId = u.id AND a.attended = 1)
         AND NOT EXISTS (SELECT 1 FROM attendance a WHERE a.userId = u.id AND a.attended = 1
                          AND a.sessionId IN (${sql.join(ids.map((i) => sql`${i}`), sql`, `)}))
       ORDER BY remaining DESC, lastPresent`)) as unknown as [Row[]];
    quiet = quietRows.map(shape);
  }

  return {
    sessions: sessionRows.map((r) => ({ id: Number(r.id), date: r.d })),
    quiet,
    never: neverRows.map(shape),
  };
}
