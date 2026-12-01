import { useAuth } from "@/_core/hooks/useAuth";
import NotSeenLately from "@/components/NotSeenLately";
import { trpc } from "@/lib/trpc";
import BVCLayout from "@/components/BVCLayout";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DialogFooter,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import {
  Calendar,
  Plus,
  Trash2,
  ChevronDown,
  ChevronRight,
  Search,
  CreditCard,
  UserCheck,
  Gift,
  AlertCircle,
  Radio,
} from "lucide-react";
import { format } from "date-fns";
import { useState, useRef } from "react";
import { getDisplayName } from "@shared/const";
import { toast } from "sonner";

// ─── Create Session Dialog ────────────────────────────────────────────────────

/**
 * The rehearsal that is most likely being created: the coming Tuesday at
 * 6:30pm, or today if today is Tuesday. Returned in the shape a
 * datetime-local input wants, which is local time with no zone on the end.
 */
function nextRehearsal(): { value: string; title: string } {
  const d = new Date();
  // Tuesday is 2. On a Tuesday this stays today; otherwise it moves forward.
  d.setDate(d.getDate() + ((2 - d.getDay() + 7) % 7));
  d.setHours(18, 30, 0, 0);
  const pad = (n: number) => String(n).padStart(2, "0");
  return {
    value: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T18:30`,
    title: `${format(d, "MMMM d")} Rehearsal`,
  };
}

function CreateSessionDialog({ onCreated }: { onCreated: () => void }) {
  const [open, setOpen] = useState(false);
  const suggested = nextRehearsal();
  // Filled in rather than blank: the session being created is almost always
  // the coming Tuesday, and this way the usual case is one click.
  const [title, setTitle] = useState(suggested.title);
  const [date, setDate] = useState(suggested.value);
  const [notes, setNotes] = useState("");

  const utils = trpc.useUtils();
  const create = trpc.sessions.create.useMutation({
    onSuccess: () => {
      utils.sessions.list.invalidate();
      setOpen(false);
      const next = nextRehearsal();
      setTitle(next.title);
      setDate(next.value);
      setNotes("");
      onCreated();
      toast.success("Session created");
    },
    onError: (e) => toast.error(e.message),
  });

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          className="flex items-center gap-2 font-semibold"
          style={{ background: "var(--ka-055-014-185)", color: "white" }}
        >
          <Plus className="w-4 h-4" /> New Session
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Create Rehearsal Session</DialogTitle>
        </DialogHeader>
        <div className="space-y-4 pt-2">
          <div>
            <Label>Session Title</Label>
            <Input
              placeholder="e.g. Tuesday Rehearsal"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="mt-1"
            />
          </div>
          <div>
            <Label>Date & Time</Label>
            <Input
              type="datetime-local"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              className="mt-1"
            />
          </div>
          <div>
            <Label>Notes (optional)</Label>
            <Textarea
              placeholder="Any notes about this session..."
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="mt-1"
              rows={3}
            />
          </div>
          <Button
            className="w-full font-semibold"
            style={{ background: "var(--ka-055-014-185)", color: "white" }}
            // Only ever disabled while the write is in flight. A
            // datetime-local input reports an empty value until every one of
            // its segments is valid, so gating on `date` left the button dead
            // on a form showing a complete-looking date, with nothing on
            // screen to say why.
            disabled={create.isPending}
            onClick={() => {
              if (!title.trim()) return toast.error("Give the session a title.");
              const when = new Date(date);
              if (!date || Number.isNaN(when.getTime())) {
                return toast.error("Pick a date and time — the date field is not filled in yet.");
              }
              create.mutate({ title: title.trim(), sessionDate: when, notes: notes || undefined });
            }}
          >
            {create.isPending ? "Creating..." : "Create Session"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ─── Session Row ──────────────────────────────────────────────────────────────

/**
 * The night's figures: attended, and how it was paid for.
 *
 * On the header rather than inside the opened panel, because the question
 * "how many came on the 25th?" was only answerable by opening the row and
 * waiting for two queries. The closed row showed "0 present" — not a figure
 * at all, just the absence of data nobody had fetched.
 *
 * Shown even at zero: a rehearsal nobody has marked yet and a rehearsal
 * nobody came to look identical otherwise, and the first is a job to do.
 */
function SessionFigures({ figures }: { figures?: SessionSummary }) {
  if (!figures) return null;
  const dot = <span style={{ color: "var(--kt-065-003-240)" }}>·</span>;

  return (
    <div className="flex items-center gap-x-2 gap-y-1 text-xs flex-wrap mt-1.5">
      <span className="flex items-center gap-1.5 font-semibold" style={{ color: "var(--kt-035-01-185)" }}>
        <UserCheck className="w-3.5 h-3.5" />
        {figures.total} attended
      </span>
      {figures.passCount > 0 && (<>{dot}
        <span className="flex items-center gap-1" style={{ color: "var(--ka-045-01-185)" }}>
          <CreditCard className="w-3.5 h-3.5" />{figures.passCount} pass
        </span></>)}
      {figures.singleCount > 0 && (<>{dot}
        <span style={{ color: "var(--kt-052-003-240)" }}>{figures.singleCount} single</span></>)}
      {figures.complimentaryCount > 0 && (<>{dot}
        <span className="flex items-center gap-1" style={{ color: "var(--kt-045-012-145)" }}>
          <Gift className="w-3.5 h-3.5" />{figures.complimentaryCount} complimentary
        </span></>)}
      {figures.onlineCount > 0 && (<>{dot}
        <span style={{ color: "var(--kt-045-010-280)" }}>{figures.onlineCount} online</span></>)}
    </div>
  );
}

/** The figures for one rehearsal, as the batched query returns them. */
type SessionSummary = {
  total: number;
  passCount: number;
  singleCount: number;
  complimentaryCount: number;
  onlineCount: number;
};

function SessionRow({
  session,
  summary,
}: {
  session: { id: number; title: string; sessionDate: Date; notes?: string | null };
  summary?: SessionSummary;
}) {
  const [expanded, setExpanded] = useState(false);
  const [memberSearch, setMemberSearch] = useState("");
  const utils = trpc.useUtils();

  const { data: members } = trpc.members.list.useQuery(undefined, { enabled: expanded });
  // Two admins mark the roll from two phones on the same account, so the list
  // has to move on its own. There is no socket here — Cloud Run runs at
  // min-instances=0 behind a Worker — so it polls while the session is open
  // and stops the moment it is collapsed.
  const LIVE = { enabled: expanded, refetchInterval: expanded ? 3000 : false, refetchOnWindowFocus: true } as const;
  const { data: attendanceData, refetch } = trpc.attendance.forSession.useQuery(
    { sessionId: session.id },
    LIVE,
  );
  const { data: stats, refetch: refetchStats } = trpc.attendance.sessionStats.useQuery(
    { sessionId: session.id },
    LIVE,
  );

  const mark = trpc.attendance.mark.useMutation({
    // The tick moves now, not when Singapore answers. The write is a
    // transaction against a database in another country behind a cold-startable
    // container; waiting for it before showing anything is what made marking a
    // roll of seventy feel broken.
    onMutate: async (variables) => {
      const key = { sessionId: session.id };
      await utils.attendance.forSession.cancel(key);
      const previous = utils.attendance.forSession.getData(key);

      utils.attendance.forSession.setData(key, (old) => {
        const rows = old ? [...old] : [];
        const i = rows.findIndex((r) => r.userId === variables.userId);
        // The server decides the real sessionType — whether a pass covers it
        // depends on a balance only it can read — so the guess here is only
        // ever on screen for the length of one round trip.
        const guess = variables.complimentary ? "complimentary" as const : "pass" as const;
        if (i === -1) {
          const member = members?.find((m) => m.id === variables.userId);
          rows.push({
            id: -Date.now(),
            sessionId: session.id,
            userId: variables.userId,
            attended: variables.attended,
            passUsed: false,
            sessionType: guess,
            markedAt: new Date(),
            userName: member?.name ?? null,
            userFirstName: member?.firstName ?? null,
            userLastName: member?.lastName ?? null,
            userEmail: member?.email ?? null,
            paidCents: 0,
          });
        } else {
          rows[i] = { ...rows[i], attended: variables.attended, sessionType: guess };
        }
        return rows;
      });

      return { previous };
    },
    onError: (e, _variables, context) => {
      // Put the tick back. A checkbox that stays on after a failed write is
      // worse than one that never moved — the roll would look complete.
      if (context?.previous) utils.attendance.forSession.setData({ sessionId: session.id }, context.previous);
      toast.error(e.message);
    },
    onSettled: (_data, _error, variables) => {
      // Reconcile against what actually landed, whichever way it went.
      refetch();
      refetchStats();
      utils.dashboard.adminStats.invalidate();
      utils.attendance.lastSessionStats.invalidate();
      // The figures a closed row shows. Without this they stayed as they were
      // when the page opened, so a rehearsal read 27 open and 20 shut.
      utils.attendance.allSessionStats.invalidate();
      utils.passes.activeForUser.invalidate({ userId: variables.userId });
      utils.members.list.invalidate();
    },
  });

  const deleteSession = trpc.sessions.delete.useMutation({
    onSuccess: () => {
      utils.sessions.list.invalidate();
      toast.success("Session deleted");
    },
    onError: (e) => toast.error(e.message),
  });

  const attendanceMap = new Map((attendanceData ?? []).map((a) => [a.userId, a]));

  // Open: the live numbers, which move as the roll is marked. Shut: the
  // batched ones, because nothing per-session is fetched for a closed row —
  // which is why the badge on a closed row used to read 0 present however
  // many people had been there.
  const figures: SessionSummary | undefined = (expanded && stats) ? stats as SessionSummary : summary;

  return (
    <Card className="border-0 shadow-sm overflow-hidden">
      {/* Session header row */}
      <div
        className="flex items-center justify-between px-5 py-4 cursor-pointer hover:bg-gray-50 transition-colors"
        onClick={() => {
          // Closing a row shows the batched figures again; fetch them fresh,
          // so whatever the open row had shown (including ticks made on
          // another phone) is what it still says when shut.
          if (expanded) utils.attendance.allSessionStats.invalidate();
          setExpanded((v) => !v);
        }}
      >
        <div className="flex items-center gap-3">
          {expanded ? (
            <ChevronDown className="w-4 h-4" style={{ color: "var(--ka-055-014-185)" }} />
          ) : (
            <ChevronRight className="w-4 h-4" style={{ color: "var(--kt-055-003-240)" }} />
          )}
          <div>
            <p className="font-semibold text-sm" style={{ color: "var(--kt-022-007-240)" }}>
              {session.title}
            </p>
            <p className="text-xs" style={{ color: "var(--kt-052-003-240)" }}>
              {format(new Date(session.sessionDate), "EEEE, d MMMM yyyy · h:mm a")}
            </p>
            <SessionFigures figures={figures} />
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={(e) => {
              e.stopPropagation();
              if (confirm("Delete this session and all its attendance records?")) {
                deleteSession.mutate({ sessionId: session.id });
              }
            }}
            className="p-1.5 rounded-md hover:bg-red-50 transition-colors"
            style={{ color: "oklch(0.577 0.245 27.325)" }}
          >
            <Trash2 className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Expanded attendance panel */}
      {expanded && (
        <div className="border-t px-5 py-4 space-y-4" style={{ borderColor: "var(--kb-088-001-240)" }}>

          {!members || members.length === 0 ? (
            <p className="text-sm" style={{ color: "var(--kt-052-003-240)" }}>
              No members found. Members will appear here once they sign in.
            </p>
          ) : (
            <div className="space-y-1">
              {/* Search bar */}
              <div className="relative mb-3">
                <Search
                  className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4"
                  style={{ color: "var(--kt-065-003-240)" }}
                />
                <Input
                  placeholder="Search members…"
                  value={memberSearch}
                  onChange={(e) => setMemberSearch(e.target.value)}
                  className="pl-9 h-9 text-sm"
                />
              </div>

              {/* Column headers */}
              <div
                className="grid text-xs font-semibold pb-2 border-b"
                style={{
                  gridTemplateColumns: "1fr auto auto",
                  color: "var(--kt-052-003-240)",
                  borderColor: "var(--kb-088-001-240)",
                }}
              >
                <span>Member</span>
                <span className="text-center px-3">Complimentary</span>
                <span className="text-center pr-2">Attended</span>
              </div>

              {[...(members ?? [])]
                .sort((a, b) => {
                  return getDisplayName(a).toLowerCase().localeCompare(getDisplayName(b).toLowerCase());
                })
                .filter(
                  (m) =>
                    memberSearch.trim() === "" ||
                    getDisplayName(m).toLowerCase().includes(memberSearch.toLowerCase()) ||
                    (m.email ?? "").toLowerCase().includes(memberSearch.toLowerCase())
                )
                .map((member) => {
                  const rec = attendanceMap.get(member.id);
                  const attended = rec?.attended ?? false;
                  const sessionType = rec?.sessionType ?? null;

                  return (
                    <MemberAttendanceRow
                      key={member.id}
                      member={member}
                      sessionId={session.id}
                      attended={attended}
                      sessionType={sessionType as "pass" | "single" | "complimentary" | "online" | null}
                      paidCents={rec?.paidCents ?? 0}
                      onMark={(attended, complimentary) =>
                        mark.mutate({ sessionId: session.id, userId: member.id, attended, complimentary })
                      }
                    />
                  );
                })}
            </div>
          )}
        </div>
      )}
    </Card>
  );
}

// ─── Assign Pass Confirmation Dialog ─────────────────────────────────────────

function AssignPassButton({
  label,
  sessions,
  memberName,
  memberId,
  existingPass,
  onAssigned,
}: {
  label: string;
  sessions: number;
  memberName: string;
  memberId: number;
  existingPass?: { id: number; remainingSessions: number } | null;
  onAssigned: (passId: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const utils = trpc.useUtils();
  const hasActivePass = !!(existingPass && existingPass.remainingSessions > 0);

  // Top-up mutation — used when member already has sessions remaining
  const topUp = trpc.passes.topUp.useMutation({
    onSuccess: (data) => {
      setOpen(false);
      utils.passes.activeForUser.invalidate({ userId: memberId });
      utils.members.list.invalidate();
      utils.dashboard.adminStats.invalidate();
      if (data?.id) onAssigned(data.id);
    },
    onError: (e) => {
      setOpen(false);
      toast.error(e.message);
    },
  });

  // Assign mutation — used when member has no active pass
  const assign = trpc.passes.assign.useMutation({
    onSuccess: (data) => {
      setOpen(false);
      utils.passes.activeForUser.invalidate({ userId: memberId });
      utils.members.list.invalidate();
      utils.dashboard.adminStats.invalidate();
      if (data?.id) onAssigned(data.id);
    },
    onError: (e) => {
      setOpen(false);
      toast.error(e.message);
    },
  });

  const isPending = topUp.isPending || assign.isPending;

  function handleConfirm() {
    if (hasActivePass && existingPass) {
      topUp.mutate({ passId: existingPass.id, userId: memberId, addSessions: sessions });
    } else {
      assign.mutate({ userId: memberId, totalSessions: sessions });
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <button
          className="text-xs px-2 py-0.5 rounded-md border font-medium transition-all hover:opacity-80 active:scale-95"
          style={{
            borderColor: "oklch(0.75 0.08 185)",
            color: "var(--kt-035-010-185)",
            background: "var(--ks-096-003-185)",
          }}
        >
          {label}
        </button>
      </DialogTrigger>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <AlertCircle className="w-5 h-5 text-amber-500" />
            {hasActivePass ? "Top Up Pass" : "Assign New Pass"}
          </DialogTitle>
        </DialogHeader>
        <div className="py-2 space-y-3 text-sm" style={{ color: "var(--kt-035-005-240)" }}>
          {hasActivePass ? (
            <>
              <p>
                <span className="font-semibold" style={{ color: "var(--kt-022-007-240)" }}>{memberName}</span>{" "}
                already has{" "}
                <span className="font-semibold" style={{ color: "var(--kt-035-010-185)" }}>
                  {existingPass!.remainingSessions} session{existingPass!.remainingSessions === 1 ? "" : "s"} remaining
                </span>.
              </p>
              <div className="px-3 py-2 rounded-lg text-xs" style={{ background: "var(--ks-096-004-185)", color: "var(--kt-030-010-185)" }}>
                Adding a <strong>{label}</strong> will <strong>top up</strong> their balance by {sessions} session{sessions === 1 ? "" : "s"} — bringing them to{" "}
                <strong>{existingPass!.remainingSessions + sessions}</strong> total.
              </div>
            </>
          ) : (
            <p>
              You are about to assign a{" "}
              <span className="font-semibold" style={{ color: "var(--kt-022-007-240)" }}>{label}</span>{" "}
              to{" "}
              <span className="font-semibold" style={{ color: "var(--kt-022-007-240)" }}>{memberName}</span>.
            </p>
          )}
        </div>
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={() => setOpen(false)} disabled={isPending}>
            Cancel
          </Button>
          <Button
            disabled={isPending}
            onClick={handleConfirm}
            style={{ background: "var(--ka-055-014-185)", color: "white" }}
          >
            {isPending
              ? (hasActivePass ? "Topping up…" : "Assigning…")
              : (hasActivePass ? `Add ${sessions} Session${sessions === 1 ? "" : "s"}` : "Yes, Assign")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─── Member Attendance Row ────────────────────────────────────────────────────

function MemberAttendanceRow({
  member,
  sessionId: _sessionId,
  attended,
  sessionType,
  paidCents,
  onMark,
}: {
  member: { id: number; name: string | null; firstName?: string | null; lastName?: string | null; email: string | null };
  sessionId: number;
  attended: boolean;
  sessionType: "pass" | "single" | "complimentary" | "online" | null;
  /** Taken at the door for this rehearsal already. */
  paidCents: number;
  onMark: (attended: boolean, complimentary: boolean) => void;
}) {
  const utils = trpc.useUtils();
  const { data: pass, refetch: refetchPass } = trpc.passes.activeForUser.useQuery({ userId: member.id });
  const isComplimentary = sessionType === "complimentary";

  // Records the money without granting a session: it was used on the night.
  const recordPayment = trpc.attendance.recordDoorPayment.useMutation({
    onSuccess: () => {
      utils.attendance.forSession.invalidate({ sessionId: _sessionId });
      utils.dashboard.lastSessionIncome.invalidate();
      utils.payments.financials.invalidate();
      toast.success("Payment recorded against this rehearsal.");
    },
    onError: (e) => toast.error(e.message),
  });

  // Undo timer ref — stores the toast ID so we can dismiss it on undo
  const undoToastRef = useRef<string | number | null>(null);

  const deletePass = trpc.passes.delete.useMutation({
    onSuccess: () => {
      refetchPass();
      utils.passes.activeForUser.invalidate({ userId: member.id });
      utils.members.list.invalidate();
      utils.dashboard.adminStats.invalidate();
      if (undoToastRef.current !== null) toast.dismiss(undoToastRef.current);
      toast.success(`Pass removed for ${getDisplayName(member, "member")}`)
    },
    onError: (e) => toast.error(e.message),
  });

  function handleAssigned(passId: number) {
    refetchPass();
    const label = pass?.totalSessions === 1 ? "Single session" : `${pass?.totalSessions ?? "?"}-pass`;
    // Show undo toast for 8 seconds
    const toastId = toast.success(
      `Pass assigned to ${getDisplayName(member, "member")}`,
      {
        duration: 8000,
        action: {
          label: "Undo",
          onClick: () => deletePass.mutate({ passId }),
        },
        description: "Tap Undo within 8 seconds to reverse this.",
      }
    );
    undoToastRef.current = toastId;
  }

  // Remaining balance label
  function PassBalanceLabel() {
    if (!pass) {
      return (
        <span className="text-xs shrink-0" style={{ color: "var(--kt-065-006-75)" }}>
          No pass
        </span>
      );
    }
    const remaining = pass.remainingSessions;
    const total = pass.totalSessions;
    const colour = remaining <= 2 ? "oklch(0.65 0.14 75)" : "oklch(0.45 0.12 185)";
    return (
      <span className="text-xs font-semibold shrink-0" style={{ color: colour }}>
        {remaining} / {total} left
      </span>
    );
  }

  return (
    <div className="py-2.5 border-b last:border-0" style={{ borderColor: "var(--kb-093-001-240)" }}>
      {/* Top row: name + balance + complimentary + checkbox */}
      <div className="grid items-center gap-2" style={{ gridTemplateColumns: "1fr auto auto" }}>
        {/* Member info */}
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <p className="text-sm font-medium truncate" style={{ color: "var(--kt-022-007-240)" }}>
              {getDisplayName(member)}
            </p>
            <PassBalanceLabel />
            {attended && sessionType === "pass" && (
              <Badge
                className="text-xs px-1.5 py-0 h-5 shrink-0"
                style={{ background: "var(--ks-088-008-185)", color: "var(--kt-035-012-185)" }}
              >
                <CreditCard className="w-3 h-3 mr-1" />
                Pass used
              </Badge>
            )}
            {attended && sessionType === "single" && (
              <Badge
                className="text-xs px-1.5 py-0 h-5 shrink-0"
                style={{ background: "var(--ks-094-004-75)", color: "var(--kt-045-012-75)" }}
              >
                Single session
              </Badge>
            )}
            {attended && sessionType === "complimentary" && (
              <Badge
                className="text-xs px-1.5 py-0 h-5 shrink-0"
                style={{ background: "var(--ks-092-006-145)", color: "var(--kt-035-012-145)" }}
              >
                <Gift className="w-3 h-3 mr-1" />
                Complimentary
              </Badge>
            )}
            {/* Somebody who sang along from home. Marked present, no pass
                deducted — they already paid for the stream — and said out
                loud, because "attended" with no badge looked like a row
                whose type had failed to render. */}
            {attended && sessionType === "online" && (
              <Badge
                className="text-xs px-1.5 py-0 h-5 shrink-0"
                style={{ background: "var(--ks-092-005-280)", color: "var(--kt-038-012-280)" }}
              >
                <Radio className="w-3 h-3 mr-1" />
                Online
              </Badge>
            )}
          </div>
          <p className="text-xs truncate" style={{ color: "var(--kt-055-003-240)" }}>
            {member.email ?? ""}
          </p>
        </div>

        {/* Complimentary toggle */}
        <div className="flex justify-center px-3">
          <TooltipProvider>
            <Tooltip>
              <TooltipTrigger asChild>
                <div>
                  <Switch
                    checked={isComplimentary}
                    disabled={!attended}
                    onCheckedChange={(checked) => onMark(true, checked)}
                    className="data-[state=checked]:bg-emerald-500 scale-90"
                  />
                </div>
              </TooltipTrigger>
              <TooltipContent side="top" className="text-xs max-w-44 text-center">
                {attended
                  ? isComplimentary
                    ? "Complimentary — no pass deducted. Toggle off to deduct from pass."
                    : "Mark as complimentary to skip pass deduction."
                  : "Mark as attended first to enable complimentary option."}
              </TooltipContent>
            </Tooltip>
          </TooltipProvider>
        </div>

        {/* Attended checkbox */}
        <div className="flex justify-center pr-2">
          <Checkbox
            checked={attended}
            // Deliberately never disabled while a write is in flight. This was
            // gated on the one mutation shared by every row, so marking one
            // person locked all seventy checkboxes until the server answered —
            // the roll could only be marked as fast as the slowest round trip.
            // The tick is optimistic now and each write is independent, so
            // marking runs at the speed of tapping.
            onCheckedChange={(checked) => onMark(!!checked, isComplimentary && !!checked)}
            className="data-[state=checked]:bg-teal-600 data-[state=checked]:border-teal-600"
          />
        </div>
      </div>

      {/* Paid on the night? A single session deducts nothing, so without this
          the money a member hands over at the door leaves no trace at all. */}
      {attended && sessionType === "single" && paidCents === 0 && (
        <div
          className="flex flex-wrap items-center gap-1.5 mt-2 rounded-md px-2 py-1.5"
          style={{ background: "var(--ks-097-002-75)" }}
        >
          <span className="text-xs font-medium" style={{ color: "var(--kt-042-01-75)" }}>
            Single session — $16 not recorded:
          </span>
          {([
            // "EFT" at a rehearsal means a card tapped on the reader, which is
            // the one that must be filed as Square. Labelled for what each
            // button actually records, not the server's value names.
            ["cash", "Cash"],
            ["card", "Card / EFTPOS"],
            ["eft", "Bank transfer"],
          ] as const).map(([channel, label]) => (
            <button
              key={channel}
              disabled={recordPayment.isPending}
              onClick={() =>
                recordPayment.mutate({
                  sessionId: _sessionId,
                  userId: member.id,
                  amountCents: 1600,
                  paymentChannel: channel,
                })
              }
              className="text-xs px-2 py-0.5 rounded border transition-colors hover:bg-white disabled:opacity-50"
              style={{ borderColor: "var(--kb-080-006-75)", color: "var(--kt-040-01-75)" }}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      {attended && sessionType === "single" && paidCents > 0 && (
        <p className="text-xs mt-2" style={{ color: "oklch(0.52 0.12 150)" }}>
          Single session — ${(paidCents / 100).toFixed(2)} recorded.
        </p>
      )}

      {/* Assign pass buttons with confirmation */}
      <div className="flex items-center gap-1.5 mt-2 flex-wrap">
        <span className="text-xs" style={{ color: "var(--kt-065-003-240)" }}>Assign:</span>
        {[
          { label: "10-Pass", sessions: 10 },
          { label: "5-Pass", sessions: 5 },
          { label: "Single", sessions: 1 },
        ].map(({ label, sessions }) => (
          <AssignPassButton
            key={sessions}
            label={label}
            sessions={sessions}
            memberName={getDisplayName(member, "this member")}
            memberId={member.id}
            existingPass={pass ?? null}
            onAssigned={handleAssigned}
          />
        ))}
      </div>
    </div>
  );
}

// ─── Page ─────────────────────────────────────────────────────────────────────

export default function Attendance() {
  const { user } = useAuth();
  const { data: sessions, isLoading } = trpc.sessions.list.useQuery();
  // Every rehearsal's figures in one request, so a closed row can show them.
  // Per-row queries would be one request per Tuesday of the year.
  //
  // Refreshed every 15 seconds and on returning to the page: during a
  // rehearsal the roll is often taken on two phones at once, and a closed
  // row should not sit on the count from when this page was opened.
  const { data: allStats } = trpc.attendance.allSessionStats.useQuery(undefined, {
    refetchInterval: 15_000,
    refetchOnWindowFocus: true,
  });
  const statsById = new Map((allStats ?? []).map((st) => [st.sessionId, st]));
  const [_refresh, setRefresh] = useState(0);

  if (user?.role !== "admin") {
    return (
      <BVCLayout>
        <div className="flex items-center justify-center h-64">
          <p style={{ color: "var(--kt-052-003-240)" }}>Admin access required.</p>
        </div>
      </BVCLayout>
    );
  }

  return (
    <BVCLayout>
      <div className="space-y-6">
        <div className="flex items-center justify-between">
          <div>
            <h1
              className="font-display text-2xl font-bold"
              style={{ color: "var(--kt-022-007-240)" }}
            >
              Attendance
            </h1>
            <p className="text-sm mt-1" style={{ color: "var(--kt-052-003-240)" }}>
              Tick a member as attended — their pass is deducted automatically. Use the Complimentary toggle for free sessions, or assign a new pass directly from each member row.
            </p>
          </div>
          <CreateSessionDialog onCreated={() => setRefresh((v) => v + 1)} />
        </div>

        <NotSeenLately />

        {isLoading ? (
          <div className="space-y-3">
            {[...Array(3)].map((_, i) => (
              <div key={i} className="h-16 rounded-xl bg-gray-100 animate-pulse" />
            ))}
          </div>
        ) : !sessions || sessions.length === 0 ? (
          <Card className="border-0 shadow-sm">
            <CardContent className="flex flex-col items-center justify-center py-16 gap-3">
              <Calendar className="w-10 h-10" style={{ color: "oklch(0.78 0.17 75)" }} />
              <p className="font-medium" style={{ color: "var(--kt-022-007-240)" }}>
                No sessions yet
              </p>
              <p className="text-sm" style={{ color: "var(--kt-052-003-240)" }}>
                Create your first rehearsal session above.
              </p>
            </CardContent>
          </Card>
        ) : (
          <div className="space-y-3">
            {sessions.map((s) => (
              <SessionRow key={s.id} session={s as any} summary={statsById.get(s.id)} />
            ))}
          </div>
        )}
      </div>
    </BVCLayout>
  );
}
