/**
 * Attendance milestones. A member earns each one when their sessions attended
 * (the Members page count: rehearsals ticked plus live streams joined) reaches
 * it, and keeps it — the count only goes up, short of an admin un-ticking a
 * mark made in error.
 *
 * Shared so the dashboard's Most Attended list and the member's own Profile
 * can never disagree about who has what.
 */
export type AttendanceTier = {
  /** Sessions needed. */
  at: number;
  key: "bronze" | "silver" | "gold" | "diamond";
  name: string;
};

export const ATTENDANCE_TIERS: readonly AttendanceTier[] = [
  { at: 10, key: "bronze", name: "Bronze" },
  { at: 20, key: "silver", name: "Silver" },
  { at: 30, key: "gold", name: "Gold" },
  { at: 50, key: "diamond", name: "Diamond" },
] as const;

/** The highest tier reached, or null below the first. */
export function tierFor(count: number): AttendanceTier | null {
  let best: AttendanceTier | null = null;
  for (const t of ATTENDANCE_TIERS) if (count >= t.at) best = t;
  return best;
}

/** The next tier to aim for, or null once the top one is reached. */
export function nextTierFor(count: number): AttendanceTier | null {
  return ATTENDANCE_TIERS.find((t) => count < t.at) ?? null;
}
