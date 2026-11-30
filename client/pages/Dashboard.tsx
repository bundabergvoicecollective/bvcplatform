import { useState } from "react";
import { Link } from "wouter";
import { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from "@/lib/trpc";
import BVCLayout from "@/components/BVCLayout";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Calendar,
  CreditCard,
  Bell,
  Megaphone,
  Users,
  Music2,
  MessageCircle,
  AlertTriangle,
  CalendarDays,
  Mic2,
  Radio,
  PartyPopper,
  Plus,
  Banknote,
  UserCheck,
  X,
} from "lucide-react";
import { format, isAfter, isBefore, addDays } from "date-fns";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { toast } from "sonner";
import { getDisplayName } from "@shared/const";
import MostAttended from "@/components/MostAttended";

function StatCard({
  icon: Icon,
  label,
  value,
  accent,
  href,
}: {
  icon: React.ElementType;
  label: string;
  value: string | number;
  accent?: string;
  href?: string;
}) {
  const inner = (
    // On a phone the icon sits above the number rather than beside it. Side
    // by side, two tiles to a row left about 90px for "Announcements", which
    // ran off the card. Stacked, the number gets the width and reads first.
    <CardContent className="relative p-4 sm:p-5 flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:gap-4">
      <div
        className="w-10 h-10 sm:w-12 sm:h-12 rounded-2xl flex items-center justify-center shrink-0 [box-shadow:inset_0_1px_0_rgb(255_255_255_/_0.22)]"
        style={{ background: accent ?? "var(--ks-094-001-240)" }}
      >
        <Icon className="w-5 h-5" style={{ color: accent ? "white" : "var(--ka-055-014-185)" }} />
      </div>
      <div className="min-w-0">
        <p className="text-[1.75rem] leading-none font-bold tracking-tight tabular-nums" style={{ color: "var(--kt-018-004-240)" }}>
          {value}
        </p>
        <p className="text-sm mt-1.5 leading-snug" style={{ color: "var(--kt-052-003-240)" }}>
          {label}
        </p>
      </div>
      {href && (
        <div className="absolute top-4 right-4 sm:static sm:ml-auto shrink-0 opacity-40">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" style={{ color: "var(--kt-035-004-240)" }}><path d="M9 18l6-6-6-6"/></svg>
        </div>
      )}
    </CardContent>
  );
  if (href) {
    // wouter's Link, not a bare <a>: an anchor reloads the whole app, and with
    // min-instances=0 that can mean several seconds of blank screen if the
    // instance has scaled down. This navigates in place, instantly.
    return (
      <Link href={href} className="block">
        <Card className="border-0 py-0 gap-0 cursor-pointer lift active:scale-[0.98] h-full">
          {inner}
        </Card>
      </Link>
    );
  }
  return (
    <Card className="border-0 py-0 gap-0 h-full">
      {inner}
    </Card>
  );
}

function passTypeLabel(passType: string): string {
  if (passType === "10-pass") return "10-Pass ($140)";
  if (passType === "5-pass") return "5-Pass ($75)";
  if (passType === "single") return "Single Session ($16)";
  if (passType === "10-pass-comp") return "10-Pass (Comp)";
  if (passType === "5-pass-comp") return "5-Pass (Comp)";
  if (passType === "single-comp") return "Single (Comp)";
  if (passType === "custom-carryover") return "Carry-over";
  return passType;
}

function squareNoteLabel(note: string | null): string {
  if (!note) return "Square payment";
  // Parse our structured note format: "user_id:1|pass_product_key:single|session_count:1"
  const parts = Object.fromEntries(
    note.split("|").map((p) => p.split(":") as [string, string])
  );
  const key = parts["pass_product_key"];
  if (key) return passTypeLabel(key);
  return note;
}

/** What each way of paying is called on screen. */
const CHANNEL_LABEL: Record<string, string> = {
  cash: "Cash",
  eft: "Bank transfer",
  card: "Card / EFTPOS (Square reader)",
  other: "Other",
  complimentary: "Complimentary",
};

function IncomeWidget() {
  const utils = trpc.useUtils();
  const { data: income, isLoading } = trpc.dashboard.lastSessionIncome.useQuery();
  const { data: members } = trpc.members.list.useQuery();
  const [showForm, setShowForm] = useState(false);
  const [selectedUserId, setSelectedUserId] = useState<string>("");
  const [passType, setPassType] = useState<string>("10-pass");
  // Cash is what is handed over at the door most often, so it is the default
  // and the common case stays one tap.
  const [channel, setChannel] = useState<"cash" | "eft" | "card" | "other">("cash");
  const [notes, setNotes] = useState("");

  const recordCash = trpc.members.recordCashPayment.useMutation({
    onSuccess: () => {
      toast.success(`${CHANNEL_LABEL[channel]} payment recorded and pass assigned.`);
      utils.dashboard.lastSessionIncome.invalidate();
      setShowForm(false);
      setSelectedUserId("");
      setPassType("10-pass");
      setChannel("cash");
      setNotes("");
    },
    onError: (e) => toast.error(e.message),
  });

  const formatCents = (cents: number) => `$${(cents / 100).toFixed(2)}`;

  const sortedMembers = [...(members ?? [])].sort((a, b) => {
    const aName = `${a.firstName ?? ""} ${a.lastName ?? ""}`.trim() || a.name || "";
    const bName = `${b.firstName ?? ""} ${b.lastName ?? ""}`.trim() || b.name || "";
    return aName.localeCompare(bName);
  });

  if (isLoading) {
    return <div className="h-48 rounded-xl bg-gray-100 animate-pulse" />;
  }

  if (!income) {
    return (
      <Card className="border-0 shadow-sm">
        <CardContent className="p-5">
          <p className="text-sm" style={{ color: "var(--kt-052-003-240)" }}>No session data yet.</p>
        </CardContent>
      </Card>
    );
  }

  // Who, by name. This list used to lead with the email address, so a member
  // whose address happens to start with a username appeared on the dashboard
  // as that username — which is how "meakin1" came to be showing instead of
  // a member's name. Square payments carry no member link, only the address
  // the buyer typed, so those still show it.
  const allPayments: { label: string; amount: number; method: string; who?: string | null }[] = [
    ...income.squarePayments.map((p) => ({
      label: squareNoteLabel(p.note),
      amount: p.amountCents,
      method: p.sourceType === "CASH" ? "Cash (Square)" : "Square",
      who: p.buyerEmail,
    })),
    ...income.cashOrders.map((o) => ({
      label: passTypeLabel(o.passType),
      amount: o.amountCents,
      // Rows written before the method was asked for carry no channel. They
      // are labelled for what is actually known about them rather than being
      // called cash, which half of them may not have been.
      method: o.paymentChannel ? CHANNEL_LABEL[o.paymentChannel] ?? "Manual" : "Manual (method not recorded)",
      who: getDisplayName(
        { firstName: o.userFirstName, lastName: o.userLastName, name: o.userName, email: o.userEmail },
        "Unknown member",
      ),
    })),
    ...income.compOrders.map((o) => ({
      label: passTypeLabel(o.passType) + " (Comp)",
      amount: 0,
      method: "Complimentary",
      who: getDisplayName(
        { firstName: o.userFirstName, lastName: o.userLastName, name: o.userName, email: o.userEmail },
        "Unknown member",
      ),
    })),
  ];

  return (
    <Card className="border-0 shadow-sm">
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between gap-2">
          <CardTitle className="text-base font-semibold flex items-center gap-2" style={{ color: "var(--kt-022-007-240)" }}>
            <Banknote className="w-4 h-4" style={{ color: "oklch(0.55 0.1 75)" }} />
            Last Rehearsal — Income
          </CardTitle>
          <button
            onClick={() => setShowForm((v) => !v)}
            className="flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-lg transition-opacity hover:opacity-80"
            style={{ background: "var(--ka-055-014-185)", color: "white" }}
          >
            {showForm ? <X className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
            {showForm ? "Cancel" : "Record Cash"}
          </button>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {/* Session info + total */}
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div>
            <p className="font-semibold text-sm" style={{ color: "var(--kt-022-007-240)" }}>{income.sessionTitle}</p>
            <p className="text-xs" style={{ color: "var(--kt-052-003-240)" }}>
              {format(new Date(income.sessionDate), "EEEE, d MMMM yyyy")}
            </p>
          </div>
          <div className="text-right">
            <p className="text-3xl font-extrabold leading-none" style={{ color: "oklch(0.55 0.1 75)" }}>
              {formatCents(income.grandTotalCents)}
            </p>
            <p className="text-xs mt-0.5" style={{ color: "var(--kt-052-003-240)" }}>
              {formatCents(income.squareTotalCents)} Square + {formatCents(income.cashTotalCents)} cash
            </p>
          </div>
        </div>

        {/* Cash recording form */}
        {showForm && (
          <div
            className="rounded-xl p-4 space-y-3 border"
            style={{ background: "var(--ks-098-001-240)", borderColor: "var(--kb-090-002-240)" }}
          >
            <p className="text-xs font-semibold uppercase tracking-wide" style={{ color: "var(--ka-045-012-185)" }}>
              Record Cash / EFTPOS Payment
            </p>
            {/* Say which night this is going against. It used to depend on the
                calendar day you happened to type it in, which is not something
                anyone should have to know. */}
            {income?.sessionTitle && (
              <p className="text-xs" style={{ color: "var(--kt-045-003-240)" }}>
                Recording against <strong>{income.sessionTitle}</strong> — the money is
                counted toward that rehearsal whichever day you enter it.
              </p>
            )}
            <div className="space-y-2">
              <Label className="text-xs" style={{ color: "var(--kt-035-004-240)" }}>Member</Label>
              <Select value={selectedUserId} onValueChange={setSelectedUserId}>
                <SelectTrigger className="h-8 text-sm">
                  <SelectValue placeholder="Select member..." />
                </SelectTrigger>
                <SelectContent>
                  {sortedMembers.map((m) => {
                    const name = `${m.firstName ?? ""} ${m.lastName ?? ""}`.trim() || m.name || "Unknown";
                    return (
                      <SelectItem key={m.id} value={String(m.id)}>
                        {name}
                      </SelectItem>
                    );
                  })}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label className="text-xs" style={{ color: "var(--kt-035-004-240)" }}>Pass Type</Label>
              <Select value={passType} onValueChange={setPassType}>
                <SelectTrigger className="h-8 text-sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="10-pass">10-Pass ($140.00)</SelectItem>
                  <SelectItem value="5-pass">5-Pass ($75.00)</SelectItem>
                  <SelectItem value="single">Single Session ($16.00)</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label className="text-xs" style={{ color: "var(--kt-035-004-240)" }}>How did they pay?</Label>
              <Select value={channel} onValueChange={(v) => setChannel(v as typeof channel)}>
                <SelectTrigger className="h-8 text-sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="cash">Cash</SelectItem>
                  <SelectItem value="eft">Bank transfer</SelectItem>
                  <SelectItem value="card">Card / EFTPOS on the Square reader</SelectItem>
                  <SelectItem value="other">Other</SelectItem>
                </SelectContent>
              </Select>
              {channel === "card" && (
                <p className="text-xs leading-snug" style={{ color: "var(--kt-052-003-240)" }}>
                  Only for a card payment that did not come through automatically.
                  Square reports its own takings, so this is kept out of the cash
                  total to stop it being counted twice.
                </p>
              )}
            </div>
            <div className="space-y-2">
              <Label className="text-xs" style={{ color: "var(--kt-035-004-240)" }}>Notes (optional)</Label>
              <Input
                className="h-8 text-sm"
                placeholder="e.g. Paid at door with cash"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
              />
            </div>
            <Button
              size="sm"
              className="w-full"
              disabled={!selectedUserId || recordCash.isPending}
              onClick={() =>
                recordCash.mutate({
                  userId: Number(selectedUserId),
                  passType: passType as "10-pass" | "5-pass" | "single",
                  paymentChannel: channel,
                  notes: notes || undefined,
                  // The rehearsal this tile is showing. Money counted on the
                  // night and typed in the next morning belongs to the night,
                  // not to the day somebody got round to entering it.
                  sessionId: income?.sessionId,
                })
              }
              style={{ background: "var(--ka-055-014-185)", color: "white" }}
            >
              {recordCash.isPending ? "Saving..." : "Save Payment"}
            </Button>
          </div>
        )}

        {/* Payment list */}
        {allPayments.length > 0 ? (
          <div className="space-y-1.5">
            <p className="text-xs font-semibold uppercase tracking-wide" style={{ color: "var(--kt-052-003-240)" }}>
              Transactions
            </p>
            <ul className="space-y-1.5">
              {allPayments.map((p, i) => (
                <li key={i} className="flex items-center justify-between gap-2 text-sm">
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className="text-xs px-1.5 py-0.5 rounded shrink-0 font-medium"
                      style={{
                        background: p.method === "Square" || p.method === "Cash (Square)"
                          ? "var(--ks-094-003-185)"
                          : p.method === "Complimentary"
                          ? "oklch(0.94 0.03 150)"
                          : "oklch(0.94 0.03 75)",
                        color: p.method === "Square" || p.method === "Cash (Square)"
                          ? "oklch(0.35 0.14 185)"
                          : p.method === "Complimentary"
                          ? "oklch(0.35 0.14 150)"
                          : "oklch(0.45 0.1 75)",
                      }}
                    >
                      {p.method}
                    </span>
                    <span className="truncate" style={{ color: "var(--kt-035-004-240)" }}>
                      {p.who ?? p.label}
                    </span>
                    {p.who && (
                      <span className="text-xs truncate" style={{ color: "var(--kt-060-003-240)" }}>
                        {p.label}
                      </span>
                    )}
                  </div>
                  <span className="font-semibold shrink-0" style={{ color: p.amount > 0 ? "var(--kt-045-01-75)" : "oklch(0.52 0.12 150)" }}>
                    {p.amount > 0 ? formatCents(p.amount) : "Comp"}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <p className="text-sm" style={{ color: "var(--kt-052-003-240)" }}>
            No payments recorded for this session yet.
          </p>
        )}
      </CardContent>
    </Card>
  );
}

/**
 * Week-on-week income, admin only.
 *
 * The bars are rose rather than the brand gold: gold at the lightness this
 * needs reads brown on a white card, which is what prompted the change. This
 * rose passes the lightness band, the chroma floor and 3:1 contrast against
 * the card, checked with a validator rather than by eye.
 *
 * One series, so no legend — the card title names the measure. Pending money
 * is deliberately not drawn: it is not income, and a second series would
 * invite reading it as though it were.
 */
const INCOME_BAR = "oklch(0.6 0.18 350)";
const INK = "var(--kt-022-007-240)";
const INK_MUTED = "var(--kt-052-003-240)";

/**
 * How many came, Tuesday by Tuesday.
 *
 * The figure existed only one rehearsal at a time, on a row you had to open,
 * so "are numbers holding up?" was a question nobody could answer without
 * opening a dozen rows and remembering what they said. A bar per rehearsal
 * answers it at a glance, and the shape of the thing — steady, climbing,
 * slipping — is the part no single number carries.
 *
 * ONE SERIES, so no legend: the card title names the measure. The breakdown
 * (pass, single, complimentary, online) is in the tooltip rather than drawn
 * as a stack, because the question this card answers is "how many", and four
 * stacked segments make the total harder to read, not easier.
 *
 * THE TEAL IS NOT INTERCHANGEABLE WITH THE INCOME PINK. Checked with the
 * palette validator: against the card they each pass the lightness band,
 * chroma floor and 3:1 contrast, but as a PAIR they fail CVD separation —
 * ΔE 4.1 for a deuteranope, where 8 is the target. They are legible here only
 * because they are two single-series cards, each named by its own title, and
 * colour is never what tells them apart. Do not put them in one chart as two
 * series: a red-green colourblind reader would see one colour.
 *
 * A rehearsal with nobody marked is drawn at zero rather than dropped. An
 * unmarked roll and an empty hall are different problems and both are worth
 * seeing; the tooltip says which one it is.
 */
const ATTEND_BAR = "var(--ka-055-014-185)";

function AttendanceChart() {
  const { data, isLoading } = trpc.attendance.allSessionStats.useQuery();

  if (isLoading) return <div className="h-64 rounded-xl bg-gray-100 animate-pulse" />;

  // The query hands back newest first; a time axis reads oldest to newest.
  const recent = [...(data ?? [])].reverse().slice(-14);

  const rows = recent.map((st) => ({
    label: format(new Date(st.sessionDate), "d MMM"),
    full: format(new Date(st.sessionDate), "EEEE d MMMM yyyy"),
    title: st.sessionTitle,
    total: st.total,
    pass: st.passCount,
    single: st.singleCount,
    comp: st.complimentaryCount,
    online: st.onlineCount,
  }));

  const marked = rows.filter((r) => r.total > 0);
  const average = marked.length
    ? Math.round(marked.reduce((n, r) => n + r.total, 0) / marked.length)
    : 0;
  const latest = marked[marked.length - 1];
  const previous = marked[marked.length - 2];

  return (
    <Card className="border-0 shadow-sm">
      <CardHeader className="pb-2">
        <CardTitle className="text-base font-semibold flex items-center gap-2" style={{ color: INK }}>
          <UserCheck className="w-4 h-4" style={{ color: ATTEND_BAR }} />
          Attendance by rehearsal
        </CardTitle>
        <div className="flex flex-wrap items-baseline gap-x-5 gap-y-1 pt-1">
          {latest && (
            <span className="text-sm" style={{ color: INK_MUTED }}>
              Last rehearsal{" "}
              <span className="text-lg font-semibold tabular-nums" style={{ color: INK }}>
                {latest.total}
              </span>
            </span>
          )}
          {previous && (
            <span className="text-sm" style={{ color: INK_MUTED }}>
              Before that <span className="font-semibold tabular-nums">{previous.total}</span>
            </span>
          )}
          {marked.length > 0 && (
            <span className="text-sm" style={{ color: INK_MUTED }}>
              Average <span className="font-semibold tabular-nums">{average}</span>
            </span>
          )}
        </div>
      </CardHeader>
      <CardContent className="pt-1">
        {!marked.length ? (
          <p className="text-sm py-8 text-center" style={{ color: INK_MUTED }}>
            No attendance has been marked yet.
          </p>
        ) : (
          <div className="h-48 -ml-2">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={rows} margin={{ top: 4, right: 4, bottom: 0, left: 0 }} barCategoryGap="22%">
                {/* Recessive: horizontal rules only, no vertical lines, no axis spines */}
                <CartesianGrid vertical={false} stroke="oklch(0.92 0.01 240)" />
                <XAxis
                  dataKey="label"
                  tickLine={false}
                  axisLine={false}
                  interval="preserveStartEnd"
                  tick={{ fontSize: 10, fill: "oklch(0.52 0.03 240)" }}
                />
                <YAxis
                  tickLine={false}
                  axisLine={false}
                  width={32}
                  allowDecimals={false}
                  tick={{ fontSize: 10, fill: "oklch(0.52 0.03 240)" }}
                />
                <Tooltip
                  cursor={{ fill: "oklch(0.95 0.01 240)" }}
                  content={({ active, payload }) => {
                    if (!active || !payload?.length) return null;
                    const row = payload[0].payload as (typeof rows)[number];
                    const parts = [
                      row.pass ? `${row.pass} on a pass` : null,
                      row.single ? `${row.single} single` : null,
                      row.comp ? `${row.comp} complimentary` : null,
                      row.online ? `${row.online} online` : null,
                    ].filter(Boolean);
                    return (
                      <div className="rounded-lg border bg-white px-3 py-2 shadow-sm">
                        <p className="text-xs" style={{ color: INK_MUTED }}>{row.full}</p>
                        {row.total === 0 ? (
                          <p className="text-sm font-semibold" style={{ color: INK }}>
                            Nobody marked
                          </p>
                        ) : (
                          <>
                            <p className="text-sm font-semibold tabular-nums" style={{ color: INK }}>
                              {row.total} attended
                            </p>
                            {parts.length > 0 && (
                              <p className="text-xs mt-0.5" style={{ color: INK_MUTED }}>
                                {parts.join(" · ")}
                              </p>
                            )}
                          </>
                        )}
                      </div>
                    );
                  }}
                />
                {/* 4px rounded ends on the data end only, anchored to the baseline */}
                <Bar dataKey="total" fill={ATTEND_BAR} radius={[4, 4, 0, 0]} maxBarSize={26} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-3 text-xs" style={{ color: INK_MUTED }}>
          <span>
            The last {rows.length} rehearsal{rows.length === 1 ? "" : "s"}. Hover a bar for how the night was paid for.
            {/* The newest rehearsal sits at zero until the roll is marked, and
                a zero bar is an empty column — which reads as a glitch rather
                than as a job still to do unless something says which it is. */}
            {rows.length > 0 && rows[rows.length - 1].total === 0 && (
              <> The last column is empty because {rows[rows.length - 1].label} has not been marked yet.</>
            )}
          </span>
          <a href="/attendance" className="underline whitespace-nowrap">
            Every rehearsal
          </a>
        </div>
      </CardContent>
    </Card>
  );
}

function WeeklyIncomeChart() {
  const { data, isLoading } = trpc.dashboard.weeklyIncome.useQuery();

  const money = (cents: number) =>
    `$${(cents / 100).toLocaleString("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const whole = (cents: number) => `$${Math.round(cents / 100).toLocaleString("en-AU")}`;

  if (isLoading) return <div className="h-64 rounded-xl bg-gray-100 animate-pulse" />;

  const weeks = data?.weeks ?? [];
  const received = weeks.reduce((n, w) => n + w.cents, 0);

  // A date-only string through `new Date()` is parsed as UTC midnight and then
  // rendered in the viewer's zone, which shows the day before for anyone west
  // of Greenwich. Build it as a local date instead.
  const localDate = (iso: string) => {
    const [y, m, d] = iso.split("-").map(Number);
    return new Date(y, m - 1, d);
  };

  const rows = weeks.map((w) => {
    const start = localDate(w.weekStart);
    return {
      label: format(start, "d MMM"),
      range: `${format(start, "EEE d MMM")} – ${format(addDays(start, 6), "EEE d MMM")}`,
      dollars: w.cents / 100,
      cents: w.cents,
    };
  });

  // This week is still running, so it is shown as a figure in its own right
  // rather than compared against a finished week as though it were one.
  const thisWeek = weeks[weeks.length - 1]?.cents ?? 0;
  const lastWeek = weeks[weeks.length - 2]?.cents ?? 0;

  return (
    <Card className="border-0 shadow-sm">
      <CardHeader className="pb-2">
        <CardTitle className="text-base font-semibold flex items-center gap-2" style={{ color: INK }}>
          <Banknote className="w-4 h-4" style={{ color: INCOME_BAR }} />
          Income by week
        </CardTitle>
        <div className="flex flex-wrap items-baseline gap-x-5 gap-y-1 pt-1">
          <span className="text-sm" style={{ color: INK_MUTED }}>
            This week so far{" "}
            <span className="text-lg font-semibold tabular-nums" style={{ color: INK }}>
              {money(thisWeek)}
            </span>
          </span>
          <span className="text-sm" style={{ color: INK_MUTED }}>
            Last week <span className="font-semibold tabular-nums">{money(lastWeek)}</span>
          </span>
          <span className="text-sm" style={{ color: INK_MUTED }}>
            {weeks.length} weeks <span className="font-semibold tabular-nums">{money(received)}</span>
          </span>
        </div>
      </CardHeader>
      <CardContent className="pt-1">
        {received === 0 ? (
          <p className="text-sm py-8 text-center" style={{ color: INK_MUTED }}>
            No payments recorded in the last {weeks.length} weeks.
          </p>
        ) : (
          <div className="h-48 -ml-2">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={rows} margin={{ top: 4, right: 4, bottom: 0, left: 0 }} barCategoryGap="22%">
                {/* Recessive: horizontal rules only, no vertical lines, no axis spines */}
                <CartesianGrid vertical={false} stroke="oklch(0.92 0.01 240)" />
                <XAxis
                  dataKey="label"
                  tickLine={false}
                  axisLine={false}
                  interval="preserveStartEnd"
                  tick={{ fontSize: 10, fill: "oklch(0.52 0.03 240)" }}
                />
                <YAxis
                  tickLine={false}
                  axisLine={false}
                  width={48}
                  tick={{ fontSize: 10, fill: "oklch(0.52 0.03 240)" }}
                  tickFormatter={(v: number) => `$${v.toLocaleString("en-AU")}`}
                />
                <Tooltip
                  cursor={{ fill: "oklch(0.95 0.01 240)" }}
                  content={({ active, payload }) => {
                    if (!active || !payload?.length) return null;
                    const row = payload[0].payload as (typeof rows)[number];
                    return (
                      <div className="rounded-lg border bg-white px-3 py-2 shadow-sm">
                        <p className="text-xs" style={{ color: INK_MUTED }}>{row.range}</p>
                        <p className="text-sm font-semibold tabular-nums" style={{ color: INK }}>
                          {money(row.cents)}
                        </p>
                      </div>
                    );
                  }}
                />
                {/* 4px rounded ends on the data end only, anchored to the baseline */}
                <Bar dataKey="dollars" fill={INCOME_BAR} radius={[4, 4, 0, 0]} maxBarSize={26} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-3 text-xs" style={{ color: INK_MUTED }}>
          <span>
            Money received, Monday to Sunday. Pass sales and shop orders.
            {data?.pendingCents ? ` ${whole(data.pendingCents)} pending is not counted.` : ""}
          </span>
          <a href="/payments" className="underline whitespace-nowrap">
            Every payment
          </a>
        </div>
      </CardContent>
    </Card>
  );
}

function AdminDashboard() {
  const { data: stats, isLoading } = trpc.dashboard.adminStats.useQuery();
  const { data: lastSession } = trpc.attendance.lastSessionStats.useQuery();
  const { data: expiredPasses } = trpc.dashboard.expiredPasses.useQuery();
  const { data: lowPasses } = trpc.dashboard.lowPasses.useQuery();
  const { data: calendarEvents } = trpc.calendar.events.useQuery();

  // Sort expired passes alphabetically
  const sortedExpired = [...(expiredPasses ?? [])].sort((a, b) => {
    const aFirst = (a.firstName ?? a.name ?? "").toLowerCase();
    const bFirst = (b.firstName ?? b.name ?? "").toLowerCase();
    const aLast = (a.lastName ?? "").toLowerCase();
    const bLast = (b.lastName ?? "").toLowerCase();
    if (aFirst !== bFirst) return aFirst.localeCompare(bFirst);
    return aLast.localeCompare(bLast);
  });

  // Sort low passes by sessions remaining (lowest first), then alphabetically
  const sortedLow = [...(lowPasses ?? [])].sort((a, b) => {
    if (a.remainingSessions !== b.remainingSessions) return a.remainingSessions - b.remainingSessions;
    const aFirst = (a.firstName ?? a.name ?? "").toLowerCase();
    const bFirst = (b.firstName ?? b.name ?? "").toLowerCase();
    return aFirst.localeCompare(bFirst);
  });

  // Upcoming calendar events: next 60 days, sorted by date
  const now = new Date();
  const cutoff = addDays(now, 60);
  const upcomingEvents = [...(calendarEvents ?? [])]
    .filter((e) => {
      const d = new Date(e.date);
      return isAfter(d, now) && isBefore(d, cutoff);
    })
    .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime())
    .slice(0, 8);

  const eventTypeIcon = (type: string) => {
    if (type === "rehearsal") return <Mic2 className="w-3.5 h-3.5 shrink-0" style={{ color: "var(--ka-055-014-185)" }} />;
    if (type === "stream") return <Radio className="w-3.5 h-3.5 shrink-0" style={{ color: "var(--ka-065-012-185)" }} />;
    if (type === "birthday") return <PartyPopper className="w-3.5 h-3.5 shrink-0" style={{ color: "oklch(0.78 0.17 75)" }} />;
    return <CalendarDays className="w-3.5 h-3.5 shrink-0" style={{ color: "var(--kt-045-01-240)" }} />;
  };

  return (
    <div className="space-y-6 animate-slide-up">
      <div>
        <h1 className="font-display text-2xl font-bold" style={{ color: "var(--kt-022-007-240)" }}>
          Admin Dashboard
        </h1>
        <p className="text-sm mt-1" style={{ color: "var(--kt-052-003-240)" }}>
          Overview of Bundaberg Voice Collective
        </p>
      </div>

      {/* Top stats row */}
      {isLoading ? (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 stagger">
          {[...Array(4)].map((_, i) => (
            <div key={i} className="h-24 rounded-xl bg-gray-100 animate-pulse" />
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 stagger">
          <StatCard
            icon={Users}
            label="Total Members"
            value={stats?.totalMembers ?? 0}
            accent="oklch(0.22 0.07 240)"
            href="/members"
          />
          <StatCard
            icon={Calendar}
            label="Sessions Held"
            value={stats?.totalSessions ?? 0}
            accent="var(--ka-055-014-185)"
            href="/attendance"
          />
          <StatCard
            icon={Music2}
            label="Library Items"
            value={stats?.totalLibraryItems ?? 0}
            accent="oklch(0.78 0.17 75)"
            href="/library"
          />
          <StatCard
            icon={Megaphone}
            label="Announcements"
            value={stats?.totalAnnouncements ?? 0}
            accent="oklch(0.65 0.12 185)"
            href="/announcements"
          />
        </div>
      )}

      {/* Last Rehearsal: Attendance + Income side by side */}
      {lastSession && (
        <div className="grid md:grid-cols-2 gap-4">
          {/* Attendance widget */}
          <Card className="border-0 shadow-sm" style={{ background: "var(--ks-097-002-185)" }}>
            <CardContent className="p-5">
              <p className="text-xs font-semibold uppercase tracking-wide mb-2" style={{ color: "var(--ka-045-012-185)" }}>
                Last Rehearsal — Attendance
              </p>
              <p className="font-semibold text-sm mb-0.5" style={{ color: "var(--kt-022-007-240)" }}>
                {lastSession.sessionTitle}
              </p>
              <p className="text-xs mb-4" style={{ color: "var(--kt-052-003-240)" }}>
                {format(new Date(lastSession.sessionDate), "EEEE, d MMMM yyyy")}
              </p>
              <div className="flex items-center gap-6">
                <div className="text-center">
                  <p className="text-4xl font-extrabold leading-none" style={{ color: "var(--kt-035-014-185)" }}>
                    {lastSession.total}
                  </p>
                  <p className="text-xs mt-1" style={{ color: "var(--kt-052-003-240)" }}>total</p>
                </div>
                <div className="flex-1 space-y-1.5">
                  <div className="flex items-center justify-between text-sm">
                    <span style={{ color: "var(--ka-045-012-185)" }}>Pass</span>
                    <span className="font-semibold" style={{ color: "var(--kt-035-014-185)" }}>{lastSession.passCount}</span>
                  </div>
                  <div className="flex items-center justify-between text-sm">
                    <span style={{ color: "oklch(0.55 0.1 75)" }}>Single</span>
                    <span className="font-semibold" style={{ color: "oklch(0.55 0.1 75)" }}>{lastSession.singleCount}</span>
                  </div>
                  {lastSession.complimentaryCount > 0 && (
                    <div className="flex items-center justify-between text-sm">
                      <span style={{ color: "oklch(0.52 0.12 150)" }}>Comp.</span>
                      <span className="font-semibold" style={{ color: "oklch(0.52 0.12 150)" }}>{lastSession.complimentaryCount}</span>
                    </div>
                  )}
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Income widget */}
          <IncomeWidget />

          {/* Week-on-week income — admin only, as the whole block is */}
          <WeeklyIncomeChart />

          {/* How many came, Tuesday by Tuesday */}
          <AttendanceChart />
        </div>
      )}

      {/* Calendar + Expired Passes row */}
      <div className="grid md:grid-cols-2 gap-6">
        {/* Upcoming Calendar */}
        <Card className="border-0 shadow-sm">
          <CardHeader className="pb-3">
            <CardTitle className="text-base font-semibold flex items-center gap-2" style={{ color: "var(--kt-022-007-240)" }}>
              <CalendarDays className="w-4 h-4" style={{ color: "var(--ka-055-014-185)" }} />
              Upcoming (next 60 days)
            </CardTitle>
          </CardHeader>
          <CardContent>
            {upcomingEvents.length > 0 ? (
              <ul className="space-y-2.5">
                {upcomingEvents.map((ev) => (
                  <li key={ev.id} className="flex items-start gap-2.5">
                    {eventTypeIcon(ev.type)}
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium leading-tight" style={{ color: "var(--kt-022-007-240)" }}>
                        {ev.title}
                      </p>
                      {ev.type === "performance" && (ev as any).location && (
                        <p className="text-xs" style={{ color: "var(--kt-052-003-240)" }}>
                          {(ev as any).location}
                        </p>
                      )}
                    </div>
                    <span className="text-xs shrink-0 font-medium" style={{ color: "var(--kt-052-003-240)" }}>
                      {format(new Date(ev.date), "d MMM")}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm" style={{ color: "var(--kt-052-003-240)" }}>
                No upcoming events in the next 60 days.
              </p>
            )}
            <a href="/calendar" className="block mt-4 text-xs font-medium" style={{ color: "var(--ka-055-014-185)" }}>
              View full calendar →
            </a>
          </CardContent>
        </Card>

        {/* Expired Passes */}
        <Card className="border-0 shadow-sm">
          <CardHeader className="pb-3">
            <CardTitle className="text-base font-semibold flex items-center gap-2" style={{ color: "var(--kt-022-007-240)" }}>
              <AlertTriangle className="w-4 h-4" style={{ color: "oklch(0.577 0.245 27.325)" }} />
              Expired Passes
              {sortedExpired.length > 0 && (
                <Badge
                  className="ml-auto text-xs px-2 py-0.5"
                  style={{ background: "oklch(0.577 0.245 27.325)", color: "white" }}
                >
                  {sortedExpired.length}
                </Badge>
              )}
            </CardTitle>
          </CardHeader>
          <CardContent>
            {sortedExpired.length > 0 ? (
              <ul className="space-y-2">
                {sortedExpired.map((m) => {
                  const displayName =
                    m.firstName || m.lastName
                      ? `${m.firstName ?? ""} ${m.lastName ?? ""}`.trim()
                      : getDisplayName(m, "Unknown");
                  return (
                    <li key={m.userId} className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <div
                          className="w-7 h-7 rounded-full flex items-center justify-center shrink-0 text-xs font-bold"
                          style={{ background: "var(--ks-097-002-27)", color: "oklch(0.577 0.245 27.325)" }}
                        >
                          {displayName.charAt(0).toUpperCase()}
                        </div>
                        <div className="min-w-0">
                          <p className="text-sm font-medium truncate" style={{ color: "var(--kt-022-007-240)" }}>
                            {displayName}
                          </p>
                          {m.email && (
                            <p className="text-xs truncate" style={{ color: "var(--kt-052-003-240)" }}>
                              {m.email}
                            </p>
                          )}
                        </div>
                      </div>
                      <span
                        className="text-xs font-semibold shrink-0 px-2 py-0.5 rounded-full"
                        style={{ background: "var(--ks-097-002-27)", color: "oklch(0.577 0.245 27.325)" }}
                      >
                        0 / {m.totalSessions}
                      </span>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="text-sm" style={{ color: "var(--kt-052-003-240)" }}>
                No members with expired passes.
              </p>
            )}
            <a href="/passes" className="block mt-4 text-xs font-medium" style={{ color: "var(--ka-055-014-185)" }}>
              Manage passes →
            </a>
          </CardContent>
        </Card>
      </div>

      {/* Low Pass Alert */}
      {sortedLow.length > 0 && (
        <Card className="border-0 shadow-sm" style={{ borderLeft: "4px solid oklch(0.70 0.15 60)" }}>
          <CardHeader className="pb-3">
            <CardTitle className="text-base font-semibold flex items-center gap-2" style={{ color: "var(--kt-022-007-240)" }}>
              <AlertTriangle className="w-4 h-4" style={{ color: "oklch(0.65 0.18 60)" }} />
              Low Pass Alert
              <Badge
                className="ml-auto text-xs px-2 py-0.5"
                style={{ background: "oklch(0.65 0.18 60)", color: "white" }}
              >
                {sortedLow.length}
              </Badge>
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-xs mb-3" style={{ color: "var(--kt-052-003-240)" }}>
              These members have 1–2 sessions remaining and may need a top-up soon.
            </p>
            <ul className="space-y-2">
              {sortedLow.map((m) => {
                const displayName = m.firstName || m.lastName
                  ? `${m.firstName ?? ""} ${m.lastName ?? ""}`.trim()
                  : getDisplayName(m, "Unknown");
                return (
                  <li key={m.userId} className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <div
                        className="w-7 h-7 rounded-full flex items-center justify-center shrink-0 text-xs font-bold"
                        style={{ background: "var(--ks-096-005-60)", color: "oklch(0.50 0.18 60)" }}
                      >
                        {displayName.charAt(0).toUpperCase()}
                      </div>
                      <div className="min-w-0">
                        <p className="text-sm font-medium truncate" style={{ color: "var(--kt-022-007-240)" }}>
                          {displayName}
                        </p>
                        {m.email && (
                          <p className="text-xs truncate" style={{ color: "var(--kt-052-003-240)" }}>
                            {m.email}
                          </p>
                        )}
                      </div>
                    </div>
                    <span
                      className="text-xs font-semibold shrink-0 px-2 py-0.5 rounded-full"
                      style={{
                        background: m.remainingSessions === 1 ? "var(--ks-097-004-25)" : "var(--ks-096-005-60)",
                        color: m.remainingSessions === 1 ? "oklch(0.52 0.18 25)" : "oklch(0.45 0.18 60)",
                      }}
                    >
                      {m.remainingSessions} left
                    </span>
                  </li>
                );
              })}
            </ul>
            <a href="/members" className="block mt-4 text-xs font-medium" style={{ color: "var(--ka-055-014-185)" }}>
              Manage members →
            </a>
          </CardContent>
        </Card>
      )}

      <MostAttended />

      {/* Quick Actions + Getting Started */}
      <div className="grid md:grid-cols-2 gap-6">
        <Card className="border-0 shadow-sm">
          <CardHeader className="pb-3">
            <CardTitle className="text-base font-semibold" style={{ color: "var(--kt-022-007-240)" }}>
              Quick Actions
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {[
              { href: "/attendance", label: "Mark Attendance", icon: Calendar, color: "var(--ka-055-014-185)" },
              { href: "/passes", label: "Manage Passes", icon: CreditCard, color: "oklch(0.78 0.17 75)" },
              { href: "/library", label: "Upload to Library", icon: Music2, color: "oklch(0.22 0.07 240)" },
              { href: "/announcements", label: "Post Announcement", icon: Megaphone, color: "oklch(0.65 0.12 185)" },
            ].map(({ href, label, icon: Icon, color }) => (
              <a
                key={href}
                href={href}
                className="flex items-center gap-3 px-4 py-3 rounded-lg text-sm font-medium transition-all hover:opacity-90 active:scale-[0.98]"
                style={{ background: color, color: "white" }}
              >
                <Icon className="w-4 h-4" />
                {label}
              </a>
            ))}
          </CardContent>
        </Card>

        <Card className="border-0 shadow-sm">
          <CardHeader className="pb-3">
            <CardTitle className="text-base font-semibold" style={{ color: "var(--kt-022-007-240)" }}>
              Getting Started
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-sm" style={{ color: "var(--kt-052-003-240)" }}>
            <p>Welcome to the BVC management portal. Here's what you can do:</p>
            <ul className="space-y-2">
              <li className="flex items-start gap-2">
                <span className="w-1.5 h-1.5 rounded-full mt-1.5 shrink-0" style={{ background: "var(--ka-055-014-185)" }} />
                Create rehearsal sessions and mark attendance for each member.
              </li>
              <li className="flex items-start gap-2">
                <span className="w-1.5 h-1.5 rounded-full mt-1.5 shrink-0" style={{ background: "oklch(0.78 0.17 75)" }} />
                Assign and top up passes. Members are notified when 2 remain.
              </li>
              <li className="flex items-start gap-2">
                <span className="w-1.5 h-1.5 rounded-full mt-1.5 shrink-0" style={{ background: "oklch(0.22 0.07 240)" }} />
                Upload sheet music PDFs and backing track audio files to the library.
              </li>
              <li className="flex items-start gap-2">
                <span className="w-1.5 h-1.5 rounded-full mt-1.5 shrink-0" style={{ background: "var(--ka-065-012-185)" }} />
                Post announcements for events, rehearsals, and general updates.
              </li>
            </ul>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

function MemberDashboard() {
  const { user } = useAuth();
  const { data: summary, isLoading } = trpc.dashboard.memberSummary.useQuery();

  const passPercent = summary?.pass
    ? Math.round((summary.pass.remainingSessions / summary.pass.totalSessions) * 100)
    : 0;

  return (
    <div className="space-y-6 animate-slide-up">
      <div>
        <h1 className="font-display text-2xl font-bold" style={{ color: "var(--kt-022-007-240)" }}>
          Welcome back, {user ? getDisplayName(user, "Singer").split(" ")[0] : "Singer"}!
        </h1>
        <p className="text-sm mt-1" style={{ color: "var(--kt-052-003-240)" }}>
          Here's your Bundaberg Voice Collective summary.
        </p>
      </div>

      {isLoading ? (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 stagger">
          {[...Array(4)].map((_, i) => (
            <div key={i} className="h-24 rounded-xl bg-gray-100 animate-pulse" />
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 stagger">
          <StatCard
            icon={Calendar}
            label="Sessions Attended"
            value={summary?.totalAttended ?? 0}
            accent="var(--ka-055-014-185)"
            href="/attendance-history"
          />
          <StatCard
            icon={CreditCard}
            label="Pass Balance"
            value={summary?.pass ? `${summary.pass.remainingSessions} / ${summary.pass.totalSessions}` : "No pass"}
            accent={
              !summary?.pass
                ? "oklch(0.52 0.03 240)"
                : summary.pass.remainingSessions <= 2
                ? "oklch(0.577 0.245 27.325)"
                : "oklch(0.78 0.17 75)"
            }
            href={!summary?.pass || (summary.pass.remainingSessions <= 2) ? "/payments" : undefined}
          />
          <StatCard
            icon={Bell}
            label="Notifications"
            value={summary?.unreadNotificationCount ?? 0}
            accent="oklch(0.22 0.07 240)"
            href={(summary?.unreadNotificationCount ?? 0) > 0 ? "/announcements" : undefined}
          />
          <StatCard
            icon={Megaphone}
            label="Unread Posts"
            value={summary?.unreadAnnouncementCount ?? 0}
            accent="oklch(0.65 0.12 185)"
            href={(summary?.unreadAnnouncementCount ?? 0) > 0 ? "/announcements" : undefined}
          />
        </div>
      )}

      <div className="grid md:grid-cols-2 gap-6">
        {/* Pass card */}
        <Card className="border-0 shadow-sm">
          <CardHeader className="pb-3">
            <CardTitle className="text-base font-semibold flex items-center gap-2" style={{ color: "var(--kt-022-007-240)" }}>
              <CreditCard className="w-4 h-4" style={{ color: "oklch(0.78 0.17 75)" }} />
              Your Session Pass
            </CardTitle>
          </CardHeader>
          <CardContent>
            {summary?.pass ? (
              <div className="space-y-4">
                <div className="flex items-end gap-2">
                  <span
                    className="text-5xl font-extrabold leading-none"
                    style={{ color: summary.pass.remainingSessions <= 2 ? "oklch(0.577 0.245 27.325)" : "oklch(0.78 0.17 75)" }}
                  >
                    {summary.pass.remainingSessions}
                  </span>
                  <span className="text-sm pb-1" style={{ color: "var(--kt-052-003-240)" }}>
                    of {summary.pass.totalSessions} sessions remaining
                  </span>
                </div>
                <div className="w-full h-3 rounded-full" style={{ background: "var(--ks-094-001-240)" }}>
                  <div
                    className="h-3 rounded-full transition-all duration-500"
                    style={{
                      width: `${passPercent}%`,
                      background: summary.pass.remainingSessions <= 2
                        ? "oklch(0.577 0.245 27.325)"
                        : "oklch(0.78 0.17 75)",
                    }}
                  />
                </div>
                {summary.pass.remainingSessions <= 2 ? (
                  <div
                    className="flex items-center justify-between gap-2 px-3 py-2.5 rounded-lg"
                    style={{ background: "var(--ks-097-002-27)" }}
                  >
                    <div className="flex items-center gap-2 text-xs font-medium" style={{ color: "oklch(0.577 0.245 27.325)" }}>
                      <Bell className="w-3.5 h-3.5 shrink-0" />
                      Only {summary.pass.remainingSessions} session{summary.pass.remainingSessions === 1 ? "" : "s"} left. Top up now!
                    </div>
                    <a
                      href="/payments"
                      className="text-xs font-semibold px-3 py-1 rounded-md shrink-0 transition-opacity hover:opacity-80"
                      style={{ background: "oklch(0.577 0.245 27.325)", color: "white" }}
                    >
                      Top Up
                    </a>
                  </div>
                ) : (
                  <a
                    href="/payments"
                    className="inline-flex items-center gap-1.5 text-xs font-medium transition-opacity hover:opacity-70"
                    style={{ color: "var(--ka-055-014-185)" }}
                  >
                    <CreditCard className="w-3.5 h-3.5" />
                    Top up your pass
                  </a>
                )}
              </div>
            ) : (
              <div className="space-y-3">
                <p className="text-sm" style={{ color: "var(--kt-052-003-240)" }}>
                  You don't have an active pass.
                </p>
                <a
                  href="/payments"
                  className="inline-flex items-center gap-2 text-sm font-semibold px-4 py-2 rounded-lg transition-opacity hover:opacity-80"
                  style={{ background: "oklch(0.78 0.17 75)", color: "white" }}
                >
                  <CreditCard className="w-4 h-4" />
                  Purchase a Pass
                </a>
              </div>
            )}
          </CardContent>
        </Card>

        {/* Unread announcements */}
        {summary?.unreadAnnouncements && summary.unreadAnnouncements.length > 0 && (
          <Card className="border-0 shadow-sm md:col-span-2">
            <CardHeader className="pb-3">
              <CardTitle className="text-base font-semibold flex items-center gap-2" style={{ color: "var(--kt-022-007-240)" }}>
                <span className="w-2 h-2 rounded-full" style={{ background: "var(--ka-055-014-185)" }} />
                Unread Announcements
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {summary.unreadAnnouncements.map((a: any) => (
                <div key={a.id} className="border-l-2 pl-3 py-1" style={{ borderColor: "oklch(0.78 0.17 75)" }}>
                  <p className="text-sm font-semibold" style={{ color: "var(--kt-022-007-240)" }}>{a.title}</p>
                  <p className="text-xs mt-0.5 line-clamp-2" style={{ color: "var(--kt-052-003-240)" }}>{a.body}</p>
                </div>
              ))}
              <a href="/announcements" className="text-xs font-medium" style={{ color: "var(--ka-055-014-185)" }}>
                View all announcements →
              </a>
            </CardContent>
          </Card>
        )}
        {/* Unread chat messages */}
        {summary?.unreadChatPreviews && summary.unreadChatPreviews.length > 0 && (
          <Card className="border-0 shadow-sm">
            <CardHeader className="pb-3">
              <CardTitle className="text-base font-semibold flex items-center gap-2" style={{ color: "var(--kt-022-007-240)" }}>
                <MessageCircle className="w-4 h-4" style={{ color: "var(--ka-055-014-185)" }} />
                Unread Messages
                <Badge
                  className="ml-auto text-xs px-2 py-0.5"
                  style={{ background: "var(--ka-055-014-185)", color: "white" }}
                >
                  {summary.unreadMessageCount}
                </Badge>
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {summary.unreadChatPreviews.map((msg: any) => (
                <div key={msg.id} className="flex items-start gap-3">
                  <div
                    className="w-8 h-8 rounded-full flex items-center justify-center shrink-0 text-xs font-bold"
                    style={{ background: "var(--ks-094-001-240)", color: "var(--kt-035-014-185)" }}
                  >
                    {(msg.senderName ?? "M").charAt(0).toUpperCase()}
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-semibold" style={{ color: "var(--kt-022-007-240)" }}>
                      {msg.senderName}
                    </p>
                    <p className="text-xs line-clamp-1" style={{ color: "var(--kt-052-003-240)" }}>
                      {msg.body}
                    </p>
                  </div>
                  <span className="text-xs shrink-0" style={{ color: "var(--kt-065-003-240)" }}>
                    {msg.createdAt ? format(new Date(msg.createdAt), "h:mm a") : ""}
                  </span>
                </div>
              ))}
              <a
                href="/messages"
                className="text-xs font-medium"
                style={{ color: "var(--ka-055-014-185)" }}
              >
                Open Chat →
              </a>
            </CardContent>
          </Card>
        )}
        <MostAttended />

        {/* Recent attendance */}
        <Card className="border-0 shadow-sm">
          <CardHeader className="pb-3">
            <CardTitle className="text-base font-semibold flex items-center gap-2" style={{ color: "var(--kt-022-007-240)" }}>
              <Calendar className="w-4 h-4" style={{ color: "var(--ka-055-014-185)" }} />
              Recent Attendance
            </CardTitle>
          </CardHeader>
          <CardContent>
            {summary?.recentAttendance && summary.recentAttendance.length > 0 ? (
              <ul className="space-y-2">
                {summary.recentAttendance.map((a, i) => (
                  <li key={i} className="flex items-center justify-between text-sm">
                    <span style={{ color: "var(--kt-035-004-240)" }}>{a.sessionTitle ?? "Session"}</span>
                    <span style={{ color: "var(--kt-055-003-240)" }}>
                      {a.sessionDate ? format(new Date(a.sessionDate), "d MMM yyyy") : ""}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm" style={{ color: "var(--kt-052-003-240)" }}>
                No attendance records yet.
              </p>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

export default function Dashboard() {
  const { user } = useAuth();
  return (
    <BVCLayout>
      {user?.role === "admin" ? <AdminDashboard /> : <MemberDashboard />}
    </BVCLayout>
  );
}
