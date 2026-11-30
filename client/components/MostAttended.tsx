import { trpc } from "@/lib/trpc";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Trophy } from "lucide-react";
import { tierFor, nextTierFor } from "@shared/attendanceBadges";
import { AttendanceBadgeChip } from "./AttendanceBadge";

const NAVY = "var(--kt-022-007-240)";
const MUTED = "var(--kt-052-003-240)";

const ordinal = (n: number) => {
  const s = ["th", "st", "nd", "rd"], v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
};

/** Place colours for the top three; everyone else gets a plain number. */
const PLACE: Record<number, { bg: string; ink: string }> = {
  1: { bg: "linear-gradient(145deg, #fff3b0, #f5c842 45%, #d89a12)", ink: "#4a3000" },
  2: { bg: "linear-gradient(145deg, #ffffff, #c9ced6 50%, #9aa1ab)", ink: "#2b3038" },
  3: { bg: "linear-gradient(145deg, #e7b48a, #b8743f 55%, #8c5329)", ink: "#fff" },
};

/**
 * Most Attended — the top ten by sessions attended (as on the Members page; admins left off), with the badge each
 * has reached, and the viewer's own place underneath so they can find
 * themselves even when they are not in the ten.
 */
export default function MostAttended() {
  const { data, isLoading } = trpc.dashboard.mostAttended.useQuery();
  const me = data?.me;
  const next = me ? nextTierFor(me.count) : null;

  return (
    <Card className="border-0 shadow-sm">
      <CardHeader className="pb-3">
        <CardTitle className="text-base font-semibold flex items-center gap-2" style={{ color: NAVY }}>
          <Trophy className="w-4 h-4" style={{ color: "oklch(0.72 0.16 75)" }} />
          Most Attended
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {isLoading ? (
          <div className="space-y-2">
            {[...Array(5)].map((_, i) => <div key={i} className="h-10 rounded-xl bg-gray-100 animate-pulse" />)}
          </div>
        ) : !data?.top.length ? (
          <p className="text-sm" style={{ color: MUTED }}>No sessions attended yet.</p>
        ) : (
          <ol className="space-y-1">
            {data.top.map((m) => {
              const tier = tierFor(m.count);
              const place = PLACE[m.rank];
              return (
                <li
                  key={m.id}
                  className="flex items-center gap-3 rounded-xl px-2 py-1.5"
                  style={m.isMe ? { background: "oklch(0.96 0.03 185)" } : undefined}
                >
                  <span
                    className="size-7 rounded-full flex items-center justify-center text-xs font-bold tabular-nums shrink-0"
                    style={place ? { background: place.bg, color: place.ink } : { background: "oklch(0.95 0.005 250)", color: MUTED }}
                  >
                    {m.rank}
                  </span>
                  <span className="flex-1 min-w-0 text-sm font-medium truncate" style={{ color: NAVY }}>{m.name}</span>
                  {tier && <AttendanceBadgeChip tier={tier} />}
                  <span className="text-sm font-semibold tabular-nums w-8 text-right shrink-0" style={{ color: NAVY }}>{m.count}</span>
                </li>
              );
            })}
          </ol>
        )}
        {me && me.count > 0 && (
          <p className="text-sm rounded-xl px-3 py-2" style={{ background: "var(--ks-0965-0006-250)", color: MUTED }}>
            {me.rank ? (
              <>You: <strong style={{ color: NAVY }}>{ordinal(me.rank)}</strong> with </>
            ) : (
              <>You've attended </>
            )}
            <strong style={{ color: NAVY }}>{me.count}</strong> session{me.count === 1 ? "" : "s"}
            {next ? <> · {next.at - me.count} more for {next.name}</> : <> · every badge earned</>}
          </p>
        )}
        <p className="text-xs" style={{ color: MUTED }}>
          Badges at 10, 20, 30 and 50 sessions — Bronze, Silver, Gold and Diamond.
        </p>
      </CardContent>
    </Card>
  );
}
