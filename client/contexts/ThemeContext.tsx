import React, { createContext, useContext, useEffect, useState } from "react";

/**
 * Appearance: light, dark, or follow the device; and, separately, the
 * Christmas theme, which sits on top of either.
 *
 * Kept on the device (localStorage) rather than the account: a member may
 * want dark on their phone at night and light on the desktop at the office,
 * and it should work before they have signed in. index.html applies the same
 * keys before the first paint, so a dark page never flashes white on load.
 */
export type ThemeMode = "light" | "dark" | "system";

const MODE_KEY = "bvc-theme";
const FESTIVE_KEY = "bvc-christmas";

interface ThemeContextType {
  mode: ThemeMode;
  /** What is actually showing once "system" is resolved. */
  theme: "light" | "dark";
  setMode: (m: ThemeMode) => void;
  christmas: boolean;
  setChristmas: (on: boolean) => void;
}

const ThemeContext = createContext<ThemeContextType | undefined>(undefined);

const read = (k: string) => {
  try { return localStorage.getItem(k); } catch { return null; }
};
const write = (k: string, v: string) => {
  try { localStorage.setItem(k, v); } catch { /* private mode: still works for this visit */ }
};
const systemDark = () =>
  typeof window !== "undefined" && !!window.matchMedia?.("(prefers-color-scheme: dark)").matches;

export function ThemeProvider({ children }: { children: React.ReactNode; defaultTheme?: string }) {
  const [mode, setModeState] = useState<ThemeMode>(() => {
    const m = read(MODE_KEY);
    return m === "light" || m === "dark" || m === "system" ? m : "system";
  });
  const [christmas, setChristmasState] = useState(() => read(FESTIVE_KEY) === "1");
  const [sysDark, setSysDark] = useState(systemDark);

  // Follow the device while on "system": turning the phone to dark at
  // sunset turns BVC dark with it, without a reload.
  useEffect(() => {
    const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
    if (!mq) return;
    const on = () => setSysDark(mq.matches);
    mq.addEventListener?.("change", on);
    return () => mq.removeEventListener?.("change", on);
  }, []);

  const theme: "light" | "dark" = mode === "system" ? (sysDark ? "dark" : "light") : mode;

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle("dark", theme === "dark");
    root.style.colorScheme = theme;
    if (christmas) root.dataset.festive = "christmas";
    else delete root.dataset.festive;
  }, [theme, christmas]);

  const setMode = (m: ThemeMode) => { setModeState(m); write(MODE_KEY, m); };
  const setChristmas = (on: boolean) => { setChristmasState(on); write(FESTIVE_KEY, on ? "1" : "0"); };

  return (
    <ThemeContext.Provider value={{ mode, theme, setMode, christmas, setChristmas }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  const context = useContext(ThemeContext);
  if (!context) throw new Error("useTheme must be used within ThemeProvider");
  return context;
}
