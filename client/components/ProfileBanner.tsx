import { useSyncExternalStore } from "react";
import { Award, Medal, Trophy, Gem } from "lucide-react";
import { ATTENDANCE_TIERS, tierFor, type AttendanceTier } from "@shared/attendanceBadges";

/**
 * Profile banners, unlocked by attendance — the way a console unlocks a
 * profile theme for an achievement. Everyone has Classic. Reaching Bronze,
 * Silver, Gold and Diamond each unlocks that banner, and the newest one is
 * worn automatically; a member can switch back to any banner they have
 * unlocked, never to one they have not.
 *
 * The choice is kept on the device. Nobody else sees a member's Profile, so
 * there is nothing to sync, and the default (the best banner earned) is
 * what almost everyone will want anyway.
 */
export type BannerKey = "classic" | AttendanceTier["key"];

type Look = { bg: string; ink: string; sub: string; Icon: typeof Award | null; anim?: string };

export const BANNERS: Record<BannerKey, Look> = {
  classic: {
    bg: "radial-gradient(70% 160% at 90% 0%, oklch(0.55 0.14 185 / 0.55), transparent 60%), radial-gradient(50% 120% at 10% 100%, oklch(0.78 0.17 75 / 0.18), transparent 60%), linear-gradient(135deg, #09090b, #1c1c22)",
    ink: "#fff", sub: "rgb(255 255 255 / 0.6)", Icon: null,
  },
  bronze: {
    bg: "repeating-linear-gradient(115deg, rgb(255 255 255 / 0.05) 0 2px, transparent 2px 14px), radial-gradient(80% 140% at 85% 10%, #f2c49b 0%, transparent 55%), linear-gradient(135deg, #5a2f14 0%, #9a5a2c 45%, #c98a55 75%, #6e3a19 100%)",
    ink: "#fff7ef", sub: "rgb(255 240 225 / 0.75)", Icon: Award,
  },
  silver: {
    bg: "repeating-linear-gradient(90deg, rgb(255 255 255 / 0.07) 0 1px, transparent 1px 4px), linear-gradient(115deg, transparent 30%, rgb(255 255 255 / 0.55) 45%, transparent 60%), linear-gradient(135deg, #5b636e 0%, #a7afb9 35%, #e6e9ed 55%, #8a929d 80%, #4b525c 100%)",
    ink: "#1b2028", sub: "rgb(27 32 40 / 0.7)", Icon: Medal,
  },
  gold: {
    bg: "radial-gradient(circle at 20% 30%, rgb(255 255 255 / 0.9) 0 1.5px, transparent 2px), radial-gradient(circle at 62% 70%, rgb(255 255 255 / 0.8) 0 1px, transparent 1.5px), radial-gradient(circle at 80% 22%, rgb(255 255 255 / 0.9) 0 1.5px, transparent 2px), radial-gradient(90% 160% at 80% 0%, #fff3b0 0%, transparent 50%), linear-gradient(135deg, #7a4a00 0%, #c8890f 35%, #f5c842 60%, #b37400 100%)",
    ink: "#3a2400", sub: "rgb(58 36 0 / 0.72)", Icon: Trophy,
  },
  diamond: {
    // Midnight, with an aurora of the badge's rainbow rim and a band of light
    // that sweeps across (layer 5, animated in index.css as bvc-aurora).
    bg: [
      "radial-gradient(circle at 14% 30%, #fff 0 1.5px, transparent 2.5px)",
      "radial-gradient(circle at 38% 78%, #fff 0 1px, transparent 2px)",
      "radial-gradient(circle at 63% 24%, #fff 0 1.5px, transparent 2.5px)",
      "radial-gradient(circle at 86% 64%, #fff 0 1px, transparent 2px)",
      "linear-gradient(110deg, transparent 40%, rgb(255 255 255 / 0.22) 50%, transparent 60%)",
      "radial-gradient(55% 130% at 15% 0%, rgb(56 189 248 / 0.65), transparent 62%)",
      "radial-gradient(50% 130% at 52% 100%, rgb(168 85 247 / 0.7), transparent 62%)",
      "radial-gradient(45% 120% at 92% 5%, rgb(236 72 153 / 0.6), transparent 62%)",
      "linear-gradient(135deg, #04040b, #15123a)",
    ].join(", "),
    ink: "#fff", sub: "rgb(255 255 255 / 0.75)", Icon: Gem, anim: "bvc-aurora",
  },
};

const KEY = "bvc-banner";
const listeners = new Set<() => void>();
const readChoice = (): BannerKey | null => {
  try { return (localStorage.getItem(KEY) as BannerKey) || null; } catch { return null; }
};

/** The banner a member is wearing: their choice if still unlocked, else their best. */
export function useBanner(count: number) {
  const choice = useSyncExternalStore(
    (cb) => { listeners.add(cb); return () => listeners.delete(cb); },
    readChoice,
    () => null,
  );
  const best: BannerKey = tierFor(count)?.key ?? "classic";
  const unlocked = (k: BannerKey) => k === "classic" || count >= (ATTENDANCE_TIERS.find((t) => t.key === k)?.at ?? Infinity);
  const current: BannerKey = choice && unlocked(choice) ? choice : best;
  const choose = (k: BannerKey) => {
    if (!unlocked(k)) return;
    try { localStorage.setItem(KEY, k); } catch { /* still applies for this visit */ }
    listeners.forEach((l) => l());
  };
  return { current, best, unlocked, choose };
}

/** The banner itself, drawn behind the top of the Profile header. */
export function ProfileBanner({ banner, count }: { banner: BannerKey; count: number }) {
  const look = BANNERS[banner];
  const tier = ATTENDANCE_TIERS.find((t) => t.key === banner);
  const Icon = look.Icon;
  return (
    <div className={`relative h-28 sm:h-32 overflow-hidden ${look.anim ?? ""}`} style={{ background: look.bg, backgroundSize: look.anim ? "100% 100%, 100% 100%, 100% 100%, 100% 100%, 300% 100%, 100% 100%, 100% 100%, 100% 100%, 100% 100%" : undefined }}>
      {Icon && (
        <Icon
          aria-hidden="true"
          className="absolute -right-4 -bottom-8 sm:right-4 w-40 h-40 rotate-[-12deg]"
          style={{ color: look.ink, opacity: 0.14 }}
          strokeWidth={1.5}
        />
      )}
      {tier && (
        <div
          className="absolute top-3 right-3 sm:top-4 sm:right-4 inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[11px] font-bold uppercase tracking-[0.14em] backdrop-blur-sm"
          style={{ background: "rgb(0 0 0 / 0.18)", color: look.ink, boxShadow: "inset 0 0 0 1px rgb(255 255 255 / 0.25)" }}
        >
          {Icon && <Icon className="w-3.5 h-3.5" strokeWidth={2.5} />}
          {tier.name} · {count} sessions
        </div>
      )}
    </div>
  );
}

/** Small swatches for choosing among unlocked banners. */
export function BannerPicker({ count }: { count: number }) {
  const { current, unlocked, choose } = useBanner(count);
  const keys: BannerKey[] = ["classic", ...ATTENDANCE_TIERS.map((t) => t.key)];
  return (
    <div className="space-y-2">
      <p className="text-sm font-medium text-foreground">Profile banner</p>
      <div className="grid grid-cols-5 gap-2">
        {keys.map((k) => {
          const open = unlocked(k);
          const tier = ATTENDANCE_TIERS.find((t) => t.key === k);
          const on = current === k;
          return (
            <button
              key={k}
              type="button"
              disabled={!open}
              onClick={() => choose(k)}
              aria-pressed={on}
              aria-label={open ? `${tier?.name ?? "Classic"} banner` : `${tier?.name} banner, unlocks at ${tier?.at} sessions`}
              className={`group flex flex-col items-center gap-1 ${open ? "" : "cursor-not-allowed"}`}
            >
              <span
                className={`relative w-full h-10 rounded-xl overflow-hidden [transition:box-shadow_var(--dur-fast)_var(--ease-bvc)] ${on ? "[box-shadow:0_0_0_2px_var(--color-card),0_0_0_4px_var(--color-primary)]" : ""}`}
                style={{ background: BANNERS[k].bg, filter: open ? undefined : "grayscale(1) brightness(0.9)", opacity: open ? 1 : 0.45 }}
              >
                {!open && (
                  <span className="absolute inset-0 flex items-center justify-center text-[10px] font-bold text-white" style={{ textShadow: "0 1px 2px rgb(0 0 0 / 0.6)" }}>
                    🔒 {tier?.at}
                  </span>
                )}
              </span>
              <span className={`text-[11px] ${on ? "font-semibold text-foreground" : "text-muted-foreground"}`}>{tier?.name ?? "Classic"}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
