"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";

type Theme = "light" | "dark" | "system";

interface ThemeContextType {
  theme: Theme | undefined;
  setTheme: React.Dispatch<React.SetStateAction<string>>;
  resolvedTheme: "light" | "dark" | undefined;
  systemTheme: "dark" | "light" | undefined;
  forcedTheme?: string | undefined;
  themes: string[];
}

const DEFAULT_CONTEXT: ThemeContextType = {
  theme: undefined,
  setTheme: () => {},
  resolvedTheme: undefined,
  systemTheme: undefined,
  forcedTheme: undefined,
  themes: ["light", "dark"],
};

const ThemeContext = createContext<ThemeContextType>(DEFAULT_CONTEXT);

function readStoredTheme(): Theme | undefined {
  if (typeof window === "undefined") return undefined;
  try {
    const stored = localStorage.getItem("theme");
    if (stored === "light" || stored === "dark" || stored === "system") {
      return stored;
    }
  } catch {
    // localStorage unavailable
  }
  return undefined;
}

export function ThemeProvider({
  children,
  forcedTheme,
}: {
  children: React.ReactNode;
  forcedTheme?: string;
  attribute?: string;
  enableSystem?: boolean;
  disableTransitionOnChange?: boolean;
  nonce?: string;
  defaultTheme?: string;
  storageKey?: string;
  themes?: string[];
}) {
  const [theme, setThemeState] = useState<Theme | undefined>(readStoredTheme);
  const [systemTheme, setSystemTheme] = useState<"dark" | "light" | undefined>(undefined);

  // Resolve system theme preference after mount
  useEffect(() => {
    if (typeof window === "undefined") return;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const update = () => setSystemTheme(media.matches ? "dark" : "light");
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  // Resolve effective theme
  const effectiveTheme = useMemo(() => {
    if (forcedTheme) return forcedTheme as Theme;
    if (theme === undefined) return undefined;
    if (theme === "system") return systemTheme;
    return theme;
  }, [theme, systemTheme, forcedTheme]);

  // Apply theme to <html> after hydration (before paint)
  useLayoutEffect(() => {
    const html = document.documentElement;
    if (!effectiveTheme) return;
    html.classList.remove("light", "dark");
    html.classList.add(effectiveTheme);
    html.style.colorScheme = effectiveTheme;
  }, [effectiveTheme]);

  // Persist theme to localStorage when it changes
  useEffect(() => {
    if (theme === undefined) return;
    try {
      localStorage.setItem("theme", theme);
    } catch {
      // localStorage unavailable
    }
  }, [theme]);

  const handleSetTheme = useCallback(
    (next: React.SetStateAction<string>) => {
      setThemeState((prev) => {
        const nextValue =
          typeof next === "function" ? next(prev ?? "light") : next;
        if (nextValue === "light" || nextValue === "dark" || nextValue === "system") {
          return nextValue as Theme;
        }
        return prev;
      });
    },
    []
  );

  const value: ThemeContextType = {
    theme,
    setTheme: handleSetTheme,
    resolvedTheme: effectiveTheme as "light" | "dark" | undefined,
    systemTheme,
    forcedTheme,
    themes: ["light", "dark"],
  };

  return (
    <ThemeContext.Provider value={value}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme(): ThemeContextType {
  return useContext(ThemeContext);
}
