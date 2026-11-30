import { Sun, Moon, MonitorSmartphone } from "lucide-react";

/** A real tree, not an outline icon: at this size an outline pine reads as a bell. */
const Tree = ({ className = "" }: { className?: string }) => (
  <span aria-hidden="true" className={`leading-none ${className}`}>🎄</span>
);
import { useTheme, type ThemeMode } from "@/contexts/ThemeContext";

const MODES: { mode: ThemeMode; label: string; Icon: typeof Sun }[] = [
  { mode: "light", label: "Light", Icon: Sun },
  { mode: "dark", label: "Dark", Icon: Moon },
  { mode: "system", label: "Match device", Icon: MonitorSmartphone },
];

/**
 * Compact version for the sidebar footer: three icon buttons and the tree.
 * On dark chrome whichever theme is chosen, so it uses its own colours.
 */
export function SidebarAppearance() {
  const { mode, setMode, christmas, setChristmas } = useTheme();
  return (
    <div className="flex items-center gap-2 px-1 mb-2">
      <div className="flex flex-1 rounded-full p-1 bg-white/[0.06]" role="radiogroup" aria-label="Appearance">
        {MODES.map(({ mode: m, label, Icon }) => (
          <button
            key={m}
            role="radio"
            aria-checked={mode === m}
            aria-label={label}
            title={label}
            onClick={() => setMode(m)}
            className={`flex-1 h-8 rounded-full flex items-center justify-center [transition:background-color_var(--dur-fast)_var(--ease-bvc),color_var(--dur-fast)_var(--ease-bvc)] ${
              mode === m ? "bg-white/[0.16] text-white" : "text-[#8b8b94] hover:text-white"
            }`}
          >
            <Icon className="w-4 h-4" />
          </button>
        ))}
      </div>
      <button
        onClick={() => setChristmas(!christmas)}
        aria-pressed={christmas}
        aria-label="Christmas theme"
        title="Christmas theme"
        className={`size-10 rounded-full flex items-center justify-center shrink-0 [transition:background-color_var(--dur-fast)_var(--ease-bvc)] ${
          christmas ? "bg-[#dc2626] text-white" : "bg-white/[0.06] text-[#8b8b94] hover:text-white"
        }`}
      >
        <Tree className="text-lg" />
      </button>
    </div>
  );
}

/**
 * Large version for the Profile page: big labelled buttons, easy to hit on a
 * phone, saying in words what each one does.
 */
export function AppearanceCard() {
  const { mode, setMode, christmas, setChristmas } = useTheme();
  return (
    <div className="rounded-[1.25rem] border bg-card p-5 sm:p-6 space-y-5 [box-shadow:var(--shadow-card)]">
      <div>
        <h2 className="font-semibold text-foreground">Appearance</h2>
        <p className="text-sm text-muted-foreground">Saved on this device. "Match device" follows your phone or computer's own light or dark setting.</p>
      </div>
      <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Appearance">
        {MODES.map(({ mode: m, label, Icon }) => {
          const on = mode === m;
          return (
            <button
              key={m}
              role="radio"
              aria-checked={on}
              onClick={() => setMode(m)}
              className={`flex flex-col items-center justify-center gap-1.5 rounded-2xl border px-2 py-3.5 text-sm font-medium [transition:background-color_var(--dur-fast)_var(--ease-bvc),border-color_var(--dur-fast)_var(--ease-bvc)] ${
                on ? "border-primary bg-primary/10 text-foreground" : "border-border text-muted-foreground hover:bg-muted"
              }`}
            >
              <Icon className={`w-5 h-5 ${on ? "text-primary" : ""}`} />
              {label}
            </button>
          );
        })}
      </div>
      <button
        onClick={() => setChristmas(!christmas)}
        aria-pressed={christmas}
        className={`w-full flex items-center gap-3 rounded-2xl border px-4 py-3.5 text-left [transition:background-color_var(--dur-fast)_var(--ease-bvc)] ${
          christmas ? "border-[#dc2626] bg-[#dc2626]/10" : "border-border hover:bg-muted"
        }`}
      >
        <span className={`size-10 rounded-full flex items-center justify-center shrink-0 ${christmas ? "bg-[#dc2626] text-white" : "bg-muted text-muted-foreground"}`}>
          <Tree className="text-xl" />
        </span>
        <span className="flex-1 min-w-0">
          <span className="block font-medium text-foreground">Christmas theme</span>
          <span className="block text-sm text-muted-foreground">Red and green, twinkling lights and falling snow</span>
        </span>
        <span
          className={`relative w-12 h-7 rounded-full shrink-0 [transition:background-color_var(--dur-fast)_var(--ease-bvc)] ${christmas ? "bg-[#16a34a]" : "bg-[oklch(0.85_0.01_250)] dark:bg-[oklch(0.4_0.01_260)]"}`}
        >
          <span className={`absolute top-1 size-5 rounded-full bg-white shadow [transition:left_var(--dur)_var(--ease-bvc)] ${christmas ? "left-6" : "left-1"}`} />
        </span>
      </button>
    </div>
  );
}
