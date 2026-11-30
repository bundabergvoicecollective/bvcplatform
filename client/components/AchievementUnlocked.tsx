import { useEffect, useState } from "react";
import { useLocation } from "wouter";
import { trpc } from "@/lib/trpc";
import { tierFor, type AttendanceTier } from "@shared/attendanceBadges";
import { AttendanceMedal } from "./AttendanceBadge";

/**
 * "Achievement unlocked" — the pop-up a member sees the first time they open
 * BVC after reaching a new badge. It slides up from the bottom, says which
 * badge and banner they have earned, and goes to Profile if tapped, where
 * the new banner is already on. It shows once per badge per device: the
 * highest badge already announced is remembered, keyed by member, so a
 * shared iPad does not announce one member's badge to the next.
 *
 * Everyone already holding a badge when this ships gets one pop-up for it,
 * which is the point: the banners are new to them too.
 */
export default function AchievementUnlocked({ userId }: { userId: number }) {
  const [, navigate] = useLocation();
  const { data } = trpc.dashboard.mostAttended.useQuery(undefined, { staleTime: 5 * 60_000 });
  const [tier, setTier] = useState<AttendanceTier | null>(null);
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    if (!data) return;
    const t = tierFor(data.me.count);
    if (!t) return;
    const key = `bvc-tier-seen-${userId}`;
    let seen = 0;
    try { seen = Number(localStorage.getItem(key) ?? 0); } catch { return; }
    if (t.at <= seen) return;
    try { localStorage.setItem(key, String(t.at)); } catch { /* shows once this visit anyway */ }
    setTier(t);
    const out = setTimeout(() => setLeaving(true), 7000);
    const gone = setTimeout(() => setTier(null), 7600);
    return () => { clearTimeout(out); clearTimeout(gone); };
  }, [data, userId]);

  if (!tier) return null;
  return (
    <div className="fixed inset-x-0 bottom-0 z-50 flex justify-center px-4 pb-[calc(1rem+env(safe-area-inset-bottom))] pointer-events-none">
      <button
        type="button"
        onClick={() => { setTier(null); navigate("/profile"); }}
        className={`pointer-events-auto flex items-center gap-3 rounded-full pl-2 pr-6 py-2 text-left ${leaving ? "bvc-achieve-out" : "bvc-achieve-in"}`}
        style={{ background: "#0b0b0f", color: "#fff", boxShadow: "0 0 0 1px rgb(255 255 255 / 0.1), 0 16px 40px -8px rgb(0 0 0 / 0.6)" }}
      >
        <span className="bvc-achieve-medal"><AttendanceMedal tier={tier} earned size={48} bare /></span>
        <span className="min-w-0">
          <span className="block text-[11px] font-semibold uppercase tracking-[0.16em]" style={{ color: "#a3e635" }}>
            Achievement unlocked
          </span>
          <span className="block font-semibold leading-tight">
            {tier.name} badge · {tier.at} sessions
          </span>
          <span className="block text-xs" style={{ color: "rgb(255 255 255 / 0.6)" }}>
            New profile banner — tap to see it
          </span>
        </span>
      </button>
    </div>
  );
}
