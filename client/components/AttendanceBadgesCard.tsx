import { trpc } from "@/lib/trpc";
import { Card, CardContent } from "@/components/ui/card";
import { Trophy } from "lucide-react";
import { ATTENDANCE_TIERS, tierFor, nextTierFor } from "@shared/attendanceBadges";
import { AttendanceMedal, AttendanceBadgeChip } from "./AttendanceBadge";
import { BannerPicker } from "./ProfileBanner";

const NAVY = "var(--kt-022-007-240)";
const MUTED = "var(--kt-052-003-240)";

/**
 * The member's own attendance badges, on their Profile: every milestone, the
 * earned ones in their colours and the rest locked, and how far to the next.
 */
export default function AttendanceBadgesCard() {
  const { data } = trpc.dashboard.mostAttended.useQuery();
  if (!data) return null;
  const count = data.me.count;
  const current = tierFor(count);
  const next = nextTierFor(count);
  const from = current?.at ?? 0;
  const pct = next ? Math.max(4, Math.round(((count - from) / (next.at - from)) * 100)) : 100;

  return (
    <Card className="border-0 py-0 gap-0">
      <CardContent className="p-5 sm:p-6 space-y-6">
        <div className="flex items-center gap-3">
          <span className="size-10 rounded-2xl flex items-center justify-center shrink-0" style={{ background: "var(--ks-096-005-85)" }}>
            <Trophy className="size-5" style={{ color: "oklch(0.62 0.15 70)" }} />
          </span>
          <div className="flex-1 min-w-0">
            <h2 className="font-semibold leading-tight" style={{ color: NAVY }}>Attendance badges</h2>
            <p className="text-sm" style={{ color: MUTED }}>
              <span className="font-semibold tabular-nums" style={{ color: NAVY }}>{count}</span> session{count === 1 ? "" : "s"} attended
            </p>
          </div>
          {current && <AttendanceBadgeChip tier={current} />}
        </div>

        <div className="grid grid-cols-4 gap-1 justify-items-center">
          {ATTENDANCE_TIERS.map((t) => (
            <AttendanceMedal key={t.key} tier={t} earned={count >= t.at} size={60} />
          ))}
        </div>

        {next ? (
          <div className="rounded-2xl px-4 py-3 space-y-2" style={{ background: "var(--ks-0975-0004-250)" }}>
            <div className="flex items-baseline justify-between gap-3 text-sm">
              <span style={{ color: MUTED }}>
                <strong className="tabular-nums" style={{ color: NAVY }}>{next.at - count}</strong> more for{" "}
                <strong style={{ color: NAVY }}>{next.name}</strong>
              </span>
              <span className="tabular-nums text-xs" style={{ color: MUTED }}>{count} / {next.at}</span>
            </div>
            <div className="h-2 rounded-full overflow-hidden" style={{ background: "var(--ks-092-0006-250)" }}>
              <div
                className="h-full rounded-full transition-all duration-700"
                style={{ width: `${pct}%`, background: "linear-gradient(90deg, #f5c842, #d89a12)" }}
              />
            </div>
          </div>
        ) : (
          <p className="text-sm font-semibold text-center" style={{ color: NAVY }}>Every badge earned — thank you for being there.</p>
        )}

        <BannerPicker count={count} />
      </CardContent>
    </Card>
  );
}
