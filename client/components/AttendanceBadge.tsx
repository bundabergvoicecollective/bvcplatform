import { Award, Medal, Trophy, Gem, Lock } from "lucide-react";
import type { AttendanceTier } from "@shared/attendanceBadges";

/**
 * The attendance milestone badges. Each step up is meant to look clearly
 * grander than the last, so a member can tell at a glance which one they have:
 *
 *   Bronze   10  warm copper, flat
 *   Silver   20  cool metal with a sheen
 *   Gold     30  rich gold, a soft glow
 *   Diamond  50  black with an iridescent rim that slowly shimmers
 */

type Style = { face: string; ink: string; ring: string; glow: string; Icon: typeof Award };

const STYLES: Record<AttendanceTier["key"], Style> = {
  bronze: {
    face: "linear-gradient(145deg, #e7b48a 0%, #b8743f 55%, #8c5329 100%)",
    ink: "#3b1f0b",
    ring: "#f3cfae",
    glow: "0 1px 2px rgb(60 30 10 / 0.25)",
    Icon: Award,
  },
  silver: {
    face: "linear-gradient(145deg, #ffffff 0%, #d4d8de 30%, #9aa1ab 60%, #e9ecef 100%)",
    ink: "#2b3038",
    ring: "#ffffff",
    glow: "0 1px 2px rgb(20 25 35 / 0.2), 0 4px 12px -4px rgb(90 100 115 / 0.45)",
    Icon: Medal,
  },
  gold: {
    face: "linear-gradient(145deg, #fff3b0 0%, #f5c842 30%, #d89a12 62%, #fbe17a 100%)",
    ink: "#4a3000",
    ring: "#fff6c9",
    glow: "0 0 0 1px rgb(216 154 18 / 0.35), 0 6px 20px -4px rgb(245 180 30 / 0.65)",
    Icon: Trophy,
  },
  diamond: {
    face: "radial-gradient(120% 120% at 30% 20%, #3a3a46 0%, #111116 55%, #050507 100%)",
    ink: "#ffffff",
    ring: "conic-gradient(from var(--bvc-shine, 0deg), #7dd3fc, #c4b5fd, #f9a8d4, #fde68a, #86efac, #7dd3fc)",
    glow: "0 0 0 1px rgb(196 181 253 / 0.4), 0 8px 28px -6px rgb(167 139 250 / 0.75)",
    Icon: Gem,
  },
};

/** A small pill for lists: the tier's colours, its icon and its name. */
export function AttendanceBadgeChip({ tier }: { tier: AttendanceTier }) {
  const s = STYLES[tier.key];
  const isDiamond = tier.key === "diamond";
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full pl-1.5 pr-2 py-0.5 text-[11px] font-bold uppercase tracking-wide whitespace-nowrap ${isDiamond ? "bvc-diamond" : ""}`}
      style={{
        background: s.face,
        color: s.ink,
        boxShadow: s.glow,
        ...(isDiamond ? { border: "1.5px solid transparent", backgroundImage: `${s.face}, ${s.ring}`, backgroundOrigin: "border-box", backgroundClip: "padding-box, border-box" } : {}),
      }}
      title={`${tier.name} — ${tier.at}+ sessions`}
    >
      <s.Icon className="size-3" strokeWidth={2.5} />
      {tier.name}
    </span>
  );
}

/**
 * A round medal for the Profile page. `earned` false draws it greyed with a
 * lock, so the next ones to aim for are visible but plainly not yet theirs.
 */
export function AttendanceMedal({
  tier,
  earned,
  size = 72,
  bare = false,
}: {
  tier: AttendanceTier;
  earned: boolean;
  size?: number;
  /** Just the medal, without the name and count under it. */
  bare?: boolean;
}) {
  const s = STYLES[tier.key];
  const isDiamond = tier.key === "diamond";
  const icon = Math.round(size * 0.42);
  if (!earned) {
    return (
      <div className="flex flex-col items-center gap-1.5">
        <div
          className="rounded-full flex items-center justify-center"
          style={{ width: size, height: size, background: "var(--ks-0965-0004-250)", boxShadow: "inset 0 0 0 1px oklch(0.92 0.006 250)" }}
        >
          <Lock style={{ width: icon * 0.6, height: icon * 0.6, color: "oklch(0.75 0.01 250)" }} />
        </div>
        <span className="text-xs font-semibold" style={{ color: "var(--kt-062-002-250)" }}>{tier.name}</span>
        <span className="text-[11px] -mt-1 tabular-nums" style={{ color: "var(--kt-07-0015-250)" }}>{tier.at}</span>
      </div>
    );
  }
  return (
    <div className="flex flex-col items-center gap-1.5">
      <div
        className={`rounded-full flex items-center justify-center ${isDiamond ? "bvc-diamond" : ""}`}
        style={{
          width: size,
          height: size,
          boxShadow: s.glow,
          border: `${Math.max(3, Math.round(size / 20))}px solid transparent`,
          backgroundImage: `${s.face}, ${isDiamond ? s.ring : `linear-gradient(${s.ring}, ${s.ring})`}`,
          backgroundOrigin: "border-box",
          backgroundClip: "padding-box, border-box",
        }}
      >
        <s.Icon style={{ width: icon, height: icon, color: s.ink }} strokeWidth={2.25} />
      </div>
      {!bare && <>
      <span className="text-xs font-bold" style={{ color: "var(--kt-022-007-240)" }}>{tier.name}</span>
      <span className="text-[11px] -mt-1 tabular-nums" style={{ color: "var(--kt-052-003-240)" }}>{tier.at}</span>
      </>}
    </div>
  );
}
