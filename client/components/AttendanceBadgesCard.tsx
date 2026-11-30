import { trpc } from "@/lib/trpc";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Trophy } from "lucide-react";
import { ATTENDANCE_TIERS, tierFor, nextTierFor } from "@shared/attendanceBadges";
import { AttendanceMedal } from "./AttendanceBadge";

const NAVY = "oklch(0.22 0.07 240)";
const MUTED = "oklch(0.52 0.03 240)";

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
  const pct = next ? Math.round(((count - from) / (next.at - from)) * 100) : 100;

  return (
    <Card className="border-0 shadow-sm">
      <CardHeader className="pb-2">
        <CardTitle className="text-base flex items-center gap-2" style={{ color: NAVY }}>
          <Trophy className="w-4 h-4" style={{ color: "oklch(0.72 0.16 75)" }} />
          Attendance badges
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-5">
        <p className="text-sm" style={{ color: MUTED }}>
          You've been to <strong style={{ color: NAVY }}>{count}</strong> rehearsal{count === 1 ? "" : "s"}
          {current ? <> and hold the <strong style={{ color: NAVY }}>{current.name}</strong> badge</> : null}.
        </p>
        <div className="grid grid-cols-4 gap-2 justify-items-center">
          {ATTENDANCE_TIERS.map((t) => (
            <AttendanceMedal key={t.key} tier={t} earned={count >= t.at} size={64} />
          ))}
        </div>
        {next ? (
          <div className="space-y-1.5">
            <div className="flex justify-between text-sm">
              <span style={{ color: MUTED }}>Next: <strong style={{ color: NAVY }}>{next.name}</strong></span>
              <span className="tabular-nums" style={{ color: MUTED }}>{next.at - count} to go</span>
            </div>
            <div className="h-2.5 rounded-full" style={{ background: "oklch(0.94 0.01 240)" }}>
              <div className="h-2.5 rounded-full transition-all duration-500" style={{ width: `${pct}%`, background: "oklch(0.72 0.16 75)" }} />
            </div>
          </div>
        ) : (
          <p className="text-sm font-semibold" style={{ color: NAVY }}>Every badge earned — thank you for being there.</p>
        )}
      </CardContent>
    </Card>
  );
}
