import { useEffect, useRef, useState } from "react";
import BVCLayout from "@/components/BVCLayout";
import { trpc } from "@/lib/trpc";
import { useAuth } from "@/_core/hooks/useAuth";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "sonner";
import { Upload, Trash2, Play, Lock, Music, Calendar, Clock } from "lucide-react";
import { trpc as trpcUtils } from "@/lib/trpc";

type Recording = {
  id: number;
  sessionId: number;
  title: string;
  description?: string | null;
  fileUrl: string;
  durationSeconds?: number | null;
  createdAt: Date;
  sessionTitle?: string | null;
  sessionDate?: Date | null;
  fileKey?: string;
};

function formatDuration(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

function formatDate(date: Date | string | null | undefined): string {
  if (!date) return "Unknown date";
  return new Date(date).toLocaleDateString("en-AU", {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

// ─── Upload Dialog ─────────────────────────────────────────────────────────────

function UploadDialog({
  open,
  onClose,
  onSuccess,
}: {
  open: boolean;
  onClose: () => void;
  onSuccess: () => void;
}) {
  const { data: sessions } = trpc.sessions.list.useQuery();
  const [sessionId, setSessionId] = useState<string>("");
  const [customSessionTitle, setCustomSessionTitle] = useState("");
  const [customSessionDate, setCustomSessionDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploadStatus, setUploadStatus] = useState("");
  const [uploadError, setUploadError] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const utils = trpcUtils.useUtils();

  const usingCustomSession = sessionId === "__custom__";
  const sessionReady = usingCustomSession
    ? Boolean(customSessionTitle.trim() && customSessionDate)
    : Boolean(sessionId);

  useEffect(() => {
    if (!uploading) return;
    const preventAccidentalExit = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", preventAccidentalExit);
    return () => window.removeEventListener("beforeunload", preventAccidentalExit);
  }, [uploading]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!file || !sessionReady || !title.trim()) {
      toast.error("Please select or enter a rehearsal session, add a title, and choose a file.");
      return;
    }
    setUploading(true);
    setUploadProgress(0);
    setUploadError("");
    setUploadStatus("Preparing your recording for secure upload…");
    try {
      const readResponse = async (response: Response) => {
        const text = await response.text();
        let payload: Record<string, unknown> = {};
        try {
          payload = text ? JSON.parse(text) as Record<string, unknown> : {};
        } catch {
          throw new Error(`The upload service returned an invalid response (status ${response.status}).`);
        }
        if (!response.ok) {
          const detail = typeof payload.detail === "string" ? ` ${payload.detail}` : "";
          const reference = typeof payload.reference === "string" ? ` Reference: ${payload.reference}.` : "";
          throw new Error(`${typeof payload.error === "string" ? payload.error : "The recording upload failed."}${detail}${reference}`);
        }
        return payload;
      };
      const chunkSize = 2 * 1024 * 1024;
      const totalChunks = Math.ceil(file.size / chunkSize);
      const initResponse = await fetch("/api/upload/recording/init", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fileName: file.name,
          mimeType: file.type || "application/octet-stream",
          fileSize: file.size,
          totalChunks,
          sessionId: usingCustomSession ? undefined : Number(sessionId),
          customSessionTitle: usingCustomSession ? customSessionTitle.trim() : undefined,
          customSessionDate: usingCustomSession ? customSessionDate : undefined,
          title: title.trim(),
          description: description.trim() || undefined,
        }),
      });
      const initialised = await readResponse(initResponse);
      const uploadId = typeof initialised.uploadId === "string" ? initialised.uploadId : "";
      if (!uploadId) throw new Error("The recording upload could not be prepared. Please try again.");

      for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex += 1) {
        setUploadStatus(`Uploading part ${chunkIndex + 1} of ${totalChunks} securely…`);
        const chunk = file.slice(chunkIndex * chunkSize, Math.min(file.size, (chunkIndex + 1) * chunkSize));
        const chunkData = new FormData();
        chunkData.append("uploadId", uploadId);
        chunkData.append("chunkIndex", String(chunkIndex));
        chunkData.append("chunk", chunk, `${file.name}.part${chunkIndex + 1}`);
        const chunkResponse = await fetch("/api/upload/recording/chunk", { method: "POST", body: chunkData });
        await readResponse(chunkResponse);
        setUploadProgress(Math.max(1, Math.round(((chunkIndex + 1) / totalChunks) * 90)));
      }

      setUploadProgress(95);
      setUploadStatus("All parts received. Saving the recording securely…");
      const completeResponse = await fetch("/api/upload/recording/complete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ uploadId }),
      });
      const completed = await readResponse(completeResponse) as { recording?: { id?: number; fileUrl?: string } };
      const savedRecordingId = completed.recording?.id;
      if (!savedRecordingId || !completed.recording?.fileUrl) {
        throw new Error("The recording was uploaded but its saved record could not be confirmed.");
      }
      setUploadProgress(100);
      setUploadStatus("Recording saved. Refreshing your recordings…");

      const refreshedRecordings = await utils.recordings.list.fetch();
      if (!refreshedRecordings.some((recording) => recording.id === savedRecordingId)) {
        throw new Error("The recording could not be confirmed in the recordings list. It has not been marked as uploaded.");
      }
      toast.success("Recording uploaded successfully.");
      onSuccess();
      onClose();
      setSessionId("");
      setCustomSessionTitle("");
      setTitle("");
      setDescription("");
      setFile(null);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Recording upload failed. Please try again.";
      setUploadError(message);
      toast.error(message);
    } finally {
      setUploading(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !v && !uploading && onClose()}>
      <DialogContent
        className="max-w-lg"
        showCloseButton={!uploading}
        onPointerDownOutside={(event) => uploading && event.preventDefault()}
        onEscapeKeyDown={(event) => uploading && event.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>Upload Rehearsal Recording</DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4 mt-2">
          <fieldset disabled={uploading} className="space-y-4 disabled:opacity-60">
          <div className="space-y-1">
            <Label htmlFor="rec-session">Rehearsal Session *</Label>
            <Select value={sessionId} onValueChange={setSessionId} disabled={uploading}>
              <SelectTrigger id="rec-session">
                <SelectValue placeholder="Select a session..." />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__custom__">Enter a custom rehearsal session…</SelectItem>
                {sessions?.map((s) => (
                  <SelectItem key={s.id} value={String(s.id)}>
                    {s.title} — {formatDate(s.sessionDate)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              Only members marked as attended for this session will be able to access the recording.
            </p>
          </div>

          {usingCustomSession && (
            <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 space-y-3 dark:bg-amber-950/20">
              <div>
                <p className="text-sm font-medium text-foreground">Custom rehearsal session</p>
                <p className="text-xs text-muted-foreground mt-0.5">
                  This creates a session for this recording when no related rehearsal appears above.
                </p>
              </div>
              <div className="space-y-1">
                <Label htmlFor="custom-rec-session">Session name *</Label>
                <Input
                  id="custom-rec-session"
                  value={customSessionTitle}
                  onChange={(e) => setCustomSessionTitle(e.target.value)}
                  placeholder="e.g. Orchestra Rehearsal — 27 August"
                  maxLength={255}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="custom-rec-date">Session date *</Label>
                <Input
                  id="custom-rec-date"
                  type="date"
                  value={customSessionDate}
                  onChange={(e) => setCustomSessionDate(e.target.value)}
                />
              </div>
            </div>
          )}

          <div className="space-y-1">
            <Label htmlFor="rec-title">Title *</Label>
            <Input
              id="rec-title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Tuesday Night Rehearsal — Full Run"
              maxLength={255}
            />
          </div>

          <div className="space-y-1">
            <Label htmlFor="rec-desc">Description (optional)</Label>
            <Textarea
              id="rec-desc"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Any notes about this recording..."
              rows={2}
            />
          </div>

          <div className="space-y-1">
            <Label>Audio / Video File *</Label>
            <div
              className="border-2 border-dashed border-border rounded-lg p-4 text-center cursor-pointer hover:border-primary transition-colors"
              onClick={() => !uploading && fileRef.current?.click()}
            >
              {file ? (
                <p className="text-sm font-medium text-foreground">{file.name}</p>
              ) : (
                <div className="space-y-1">
                  <Upload className="h-6 w-6 mx-auto text-muted-foreground" />
                  <p className="text-sm text-muted-foreground">
                    Click to select a file (mp3, m4a, wav, mp4, webm)
                  </p>
                </div>
              )}
            </div>
            <input
              ref={fileRef}
              type="file"
              className="hidden"
              accept="audio/mpeg,audio/mp4,audio/wav,audio/webm,audio/ogg,video/mp4,video/webm,.mp3,.m4a,.wav,.mp4,.webm,.ogg"
              disabled={uploading}
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
          </div>
          </fieldset>

          {uploading && (
            <div
              className="rounded-lg border p-3 space-y-2"
              style={{ borderColor: "var(--ka-068-010-185)", background: "var(--ks-096-0025-185)" }}
              aria-live="polite"
            >
              <div className="flex items-center justify-between gap-3 text-sm font-medium" style={{ color: "var(--kt-030-010-185)" }}>
                <span>{uploadStatus}</span>
                <span>{uploadProgress}%</span>
              </div>
              <div className="h-2 rounded-full overflow-hidden" style={{ background: "var(--ks-088-003-185)" }}>
                <div
                  className="h-full rounded-full transition-[width] duration-200"
                  style={{ width: `${uploadProgress}%`, background: "var(--ka-055-014-185)" }}
                />
              </div>
              <p className="text-xs" style={{ color: "var(--kt-042-006-185)" }}>
                Please keep this window open. Closing, navigating away, or cancelling is disabled until the upload finishes.
              </p>
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={onClose} disabled={uploading}>
              {uploading ? "Upload in progress" : "Cancel"}
            </Button>
            <Button type="submit" disabled={uploading || !file || !sessionReady || !title.trim()}>
              {uploading ? `Uploading ${uploadProgress}%` : "Upload Recording"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ─── Recording Card ────────────────────────────────────────────────────────────

function RecordingCard({
  recording,
  isAdmin,
  onDelete,
}: {
  recording: Recording;
  isAdmin: boolean;
  onDelete: (id: number) => void;
}) {
  const [playing, setPlaying] = useState(false);
  const audioRef = useRef<HTMLAudioElement>(null);

  const togglePlay = () => {
    if (!audioRef.current) return;
    if (playing) {
      audioRef.current.pause();
      setPlaying(false);
    } else {
      audioRef.current.play();
      setPlaying(true);
    }
  };

  const isAudio =
    !recording.fileUrl.match(/\.(mp4|webm|mov)$/i);

  return (
    <Card className="overflow-hidden hover:shadow-md transition-shadow">
      <CardContent className="p-0">
        <div className="flex items-start gap-4 p-4">
          {/* Icon / Play button */}
          <button
            onClick={togglePlay}
            className="flex-shrink-0 w-12 h-12 rounded-full bg-primary/10 hover:bg-primary/20 flex items-center justify-center transition-colors"
            title={playing ? "Pause" : "Play"}
          >
            {playing ? (
              <span className="w-3 h-3 border-l-2 border-r-2 border-primary" />
            ) : (
              <Play className="h-5 w-5 text-primary ml-0.5" />
            )}
          </button>

          {/* Info */}
          <div className="flex-1 min-w-0">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="font-semibold text-foreground truncate">{recording.title}</p>
                {recording.description && (
                  <p className="text-sm text-muted-foreground mt-0.5 line-clamp-2">
                    {recording.description}
                  </p>
                )}
              </div>
              {isAdmin && (
                <button
                  onClick={() => onDelete(recording.id)}
                  className="flex-shrink-0 p-1.5 rounded hover:bg-destructive/10 text-muted-foreground hover:text-destructive transition-colors"
                  title="Delete recording"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-3 mt-2">
              {recording.sessionTitle && (
                <span className="flex items-center gap-1 text-xs text-muted-foreground">
                  <Music className="h-3 w-3" />
                  {recording.sessionTitle}
                </span>
              )}
              {recording.sessionDate && (
                <span className="flex items-center gap-1 text-xs text-muted-foreground">
                  <Calendar className="h-3 w-3" />
                  {formatDate(recording.sessionDate)}
                </span>
              )}
              {recording.durationSeconds && (
                <span className="flex items-center gap-1 text-xs text-muted-foreground">
                  <Clock className="h-3 w-3" />
                  {formatDuration(recording.durationSeconds)}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Audio/Video player */}
        {isAudio ? (
          <audio
            ref={audioRef}
            src={recording.fileUrl}
            className="w-full px-4 pb-3"
            controls
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onEnded={() => setPlaying(false)}
          />
        ) : (
          <video
            ref={audioRef as React.RefObject<HTMLVideoElement>}
            src={recording.fileUrl}
            className="w-full"
            controls
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onEnded={() => setPlaying(false)}
          />
        )}
      </CardContent>
    </Card>
  );
}

// ─── Main Page ─────────────────────────────────────────────────────────────────

export default function RehearsalRecordings() {
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";

  const { data: recordings, isLoading } = trpc.recordings.list.useQuery();
  const utils = trpcUtils.useUtils();

  const [uploadOpen, setUploadOpen] = useState(false);
  const [deleteId, setDeleteId] = useState<number | null>(null);

  const deleteMutation = trpc.recordings.delete.useMutation({
    onSuccess: () => {
      utils.recordings.list.invalidate();
      toast.success("Recording deleted.");
      setDeleteId(null);
    },
    onError: (e) => toast.error(e.message || "Delete failed."),
  });

  return (
    <BVCLayout>
      <div className="max-w-3xl mx-auto">
        {/* Header */}
        <div className="flex items-start justify-between mb-6">
          <div>
            <h1 className="text-2xl font-bold text-foreground">Rehearsal Recordings</h1>
            <p className="text-muted-foreground mt-1">
              {isAdmin
                ? "Manage and upload rehearsal recordings for your members."
                : "Access recordings from rehearsals you attended."}
            </p>
          </div>
          {isAdmin && (
            <Button onClick={() => setUploadOpen(true)} className="gap-2 flex-shrink-0">
              <Upload className="h-4 w-4" />
              Upload Recording
            </Button>
          )}
        </div>

        {/* Content */}
        {isLoading ? (
          <div className="space-y-4">
            {[1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-28 w-full rounded-xl" />
            ))}
          </div>
        ) : recordings && recordings.length > 0 ? (
          <div className="space-y-4">
            {recordings.map((r) => (
              <RecordingCard
                key={r.id}
                recording={r as Recording}
                isAdmin={isAdmin}
                onDelete={setDeleteId}
              />
            ))}
          </div>
        ) : (
          <Card>
            <CardContent className="py-16 text-center">
              {isAdmin ? (
                <>
                  <Music className="h-10 w-10 mx-auto text-muted-foreground mb-3" />
                  <p className="font-medium text-foreground mb-1">No recordings yet</p>
                  <p className="text-sm text-muted-foreground mb-4">
                    Upload your first rehearsal recording to get started.
                  </p>
                  <Button onClick={() => setUploadOpen(true)} className="gap-2">
                    <Upload className="h-4 w-4" />
                    Upload Recording
                  </Button>
                </>
              ) : (
                <>
                  <Lock className="h-10 w-10 mx-auto text-muted-foreground mb-3" />
                  <p className="font-medium text-foreground mb-1">No recordings available</p>
                  <p className="text-sm text-muted-foreground">
                    Recordings are only available to members who attended that rehearsal.
                    Attend a rehearsal to unlock access to its recording.
                  </p>
                </>
              )}
            </CardContent>
          </Card>
        )}
      </div>

      {/* Upload dialog */}
      <UploadDialog
        open={uploadOpen}
        onClose={() => setUploadOpen(false)}
        onSuccess={() => {}}
      />

      {/* Delete confirm */}
      <AlertDialog open={deleteId !== null} onOpenChange={(v) => !v && setDeleteId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Recording</AlertDialogTitle>
            <AlertDialogDescription>
              This will permanently delete the recording. Members who attended this rehearsal will
              lose access to it. This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => deleteId !== null && deleteMutation.mutate({ id: deleteId })}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </BVCLayout>
  );
}
