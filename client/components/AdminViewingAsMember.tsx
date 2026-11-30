import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { ShieldOff } from "lucide-react";
import { toast } from "sonner";

/**
 * "Why has the admin menu gone?"
 *
 * An admin viewing as a member sees an app with most of its controls missing,
 * and nothing on screen would otherwise say why. Half an hour later that is a
 * bug report about the site being broken.
 *
 * So: a bar across the top of every page, for as long as the rights are down,
 * carrying the reason and the way back. Not dismissible — unlike the
 * notifications prompt, this one describes a state the person is currently in
 * and can end with one tap, and hiding it would strand them in an app that
 * looks broken.
 */
export default function AdminViewingAsMember({
  user,
}: {
  user?: { realRole?: string; adminMode?: boolean } | null;
}) {
  const utils = trpc.useUtils();
  const setMode = trpc.auth.setAdminMode.useMutation({
    onSuccess: async () => {
      await utils.invalidate();
      toast.success("Back to admin view.");
    },
    onError: (e) => toast.error(e.message),
  });

  // Only for someone who really is an admin and has their rights down.
  if (user?.realRole !== "admin" || user?.adminMode !== false) return null;

  return (
    <div
      className="flex items-center gap-3 px-4 py-2.5 border-b"
      style={{ background: "var(--ks-096-005-75)", borderColor: "var(--kb-088-007-75)" }}
    >
      <ShieldOff className="w-4 h-4 shrink-0" style={{ color: "var(--kt-045-012-60)" }} />
      <p className="text-sm min-w-0 flex-1" style={{ color: "var(--kt-035-007-60)" }}>
        <strong>Viewing as a member.</strong> Your admin pages and buttons are
        hidden while you look.
      </p>
      <Button
        size="sm"
        className="shrink-0 font-semibold"
        disabled={setMode.isPending}
        onClick={() => setMode.mutate({ on: true })}
        style={{ background: "var(--ka-055-014-185)", color: "white" }}
      >
        {setMode.isPending ? "Switching…" : "Back to admin view"}
      </Button>
    </div>
  );
}
