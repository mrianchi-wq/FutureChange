import { createContext, ReactNode, useContext, useEffect, useMemo, useState } from "react";

export const THEME_OPTIONS = [
  { id: "purple", name: "Royal Purple", accent: "#7650D8" },
  { id: "blue", name: "Midnight Blue", accent: "#2877D4" },
  { id: "green", name: "Emerald Green", accent: "#159879" },
  { id: "red", name: "Crimson Red", accent: "#C44258" },
  { id: "gold", name: "Black & Gold", accent: "#B68A35" },
  { id: "magenta", name: "Neon Magenta", accent: "#C13BC4" }
] as const;

export type ThemeId = typeof THEME_OPTIONS[number]["id"];
export type DisplayMode = "light" | "dark" | "system";

type ThemeContextValue = {
  theme: ThemeId;
  mode: DisplayMode;
  setTheme: (theme: ThemeId) => void;
  setMode: (mode: DisplayMode) => void;
};

const STORAGE_KEY = "futurechange.appearance.v1";
const ThemeContext = createContext<ThemeContextValue | null>(null);

function readSavedAppearance(): { theme: ThemeId; mode: DisplayMode } {
  if (typeof window === "undefined") return { theme: "purple", mode: "light" };
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved) {
      const parsed = JSON.parse(saved) as { theme?: string; mode?: string };
      const theme = THEME_OPTIONS.some(option => option.id === parsed.theme) ? parsed.theme as ThemeId : "purple";
      const mode = ["light", "dark", "system"].includes(parsed.mode ?? "") ? parsed.mode as DisplayMode : "light";
      return { theme, mode };
    }
  } catch {
    // Storage may be unavailable; keep the safe default appearance.
  }
  return { theme: "purple", mode: "light" };
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [appearance, setAppearance] = useState(readSavedAppearance);

  useEffect(() => {
    let media: MediaQueryList | undefined;
    const apply = () => {
      const resolvedMode = appearance.mode === "system"
        ? (media?.matches ? "dark" : "light")
        : appearance.mode;
      document.documentElement.dataset.theme = appearance.theme;
      document.documentElement.dataset.mode = resolvedMode;
      document.documentElement.style.colorScheme = resolvedMode;
    };

    if (typeof window !== "undefined" && window.matchMedia) {
      media = window.matchMedia("(prefers-color-scheme: dark)");
      media.addEventListener?.("change", apply);
    }
    apply();

    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(appearance));
    } catch {
      // The current tab still keeps the selected appearance in React state.
    }

    return () => media?.removeEventListener?.("change", apply);
  }, [appearance]);

  useEffect(() => {
    function syncAcrossTabs(event: StorageEvent) {
      if (event.key !== STORAGE_KEY || !event.newValue) return;
      try {
        const parsed = JSON.parse(event.newValue) as { theme?: string; mode?: string };
        if (THEME_OPTIONS.some(option => option.id === parsed.theme) && ["light", "dark", "system"].includes(parsed.mode ?? "")) {
          setAppearance({ theme: parsed.theme as ThemeId, mode: parsed.mode as DisplayMode });
        }
      } catch {
        // Ignore malformed cross-tab preference updates.
      }
    }
    window.addEventListener("storage", syncAcrossTabs);
    return () => window.removeEventListener("storage", syncAcrossTabs);
  }, []);

  const value = useMemo<ThemeContextValue>(() => ({
    theme: appearance.theme,
    mode: appearance.mode,
    setTheme: theme => setAppearance(current => ({ ...current, theme })),
    setMode: mode => setAppearance(current => ({ ...current, mode }))
  }), [appearance]);

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme() {
  const context = useContext(ThemeContext);
  if (!context) throw new Error("useTheme must be used inside ThemeProvider.");
  return context;
}
