import { useMemo } from "react";
import { useTheme } from "@/contexts/ThemeContext";

/**
 * Falling snow, drawn over every page while the Christmas theme is on.
 *
 * Pure CSS animation on a fixed layer that ignores taps, so it never gets in
 * the way of a button. Fewer flakes on a phone, where the screen is small and
 * the battery matters. Anyone whose device asks for reduced motion gets no
 * snow at all (index.css), rather than flakes frozen mid-air.
 */
export function Snowfall() {
  const { christmas } = useTheme();
  const flakes = useMemo(() => {
    const n = typeof window !== "undefined" && window.innerWidth < 700 ? 28 : 55;
    return Array.from({ length: n }, (_, i) => {
      const r = (k: number) => {
        const x = Math.sin(i * 12.9898 + k * 78.233) * 43758.5453;
        return x - Math.floor(x);
      };
      return {
        left: r(1) * 100,
        size: 8 + r(2) * 14,
        duration: 9 + r(3) * 14,
        delay: -r(4) * 23,
        drift: (r(5) - 0.5) * 80,
        opacity: 0.55 + r(6) * 0.45,
        // U+FE0E asks for the plain text snowflake, not the blue emoji.
        glyph: r(7) > 0.5 ? "\u2744\uFE0E" : "•",
      };
    });
  }, []);
  if (!christmas) return null;
  return (
    <div className="bvc-snow" aria-hidden="true">
      {flakes.map((f, i) => (
        <span
          key={i}
          className="bvc-flake"
          style={{
            left: `${f.left}%`,
            fontSize: f.glyph === "•" ? f.size * 0.9 : f.size,
            animationDuration: `${f.duration}s`,
            animationDelay: `${f.delay}s`,
            opacity: f.opacity,
            ["--drift" as string]: `${f.drift}px`,
          }}
        >
          {f.glyph}
        </span>
      ))}
    </div>
  );
}

const BULBS = ["#ef4444", "#22c55e", "#facc15", "#3b82f6", "#f97316", "#ef4444", "#22c55e", "#facc15", "#3b82f6", "#f97316"];

/** A string of twinkling lights, hung under the logo in the sidebar. */
export function ChristmasLights() {
  const { christmas } = useTheme();
  if (!christmas) return null;
  return (
    <div className="bvc-lights" aria-hidden="true">
      {BULBS.map((c, i) => (
        <span key={i} className="bvc-bulb" style={{ background: c, color: c, animationDelay: `${(i % 4) * 0.4}s` }} />
      ))}
    </div>
  );
}
