"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { message, interpolate } from "../i18n/catalog";
import { isLocale, isTheme, type Locale, type Theme } from "../i18n/config";
import { DEFAULT_LOCALE, DEFAULT_THEME, readPreferences } from "../i18n/preference-cookies";

interface Preferences {
  locale: Locale;
  theme: Theme;
  setLocale: (locale: Locale) => void;
  setTheme: (theme: Theme) => void;
  t: (
    source: string,
    values?: Record<string, string | number | boolean | null | undefined>,
  ) => string;
}
const Context = createContext<Preferences | null>(null);

/** Hydrate with the static defaults, then restore the saved display preferences. */
export function PreferencesProvider({ children }: { children: ReactNode }) {
  const [locale, updateLocale] = useState<Locale>(DEFAULT_LOCALE);
  const [theme, updateTheme] = useState<Theme>(DEFAULT_THEME);
  const [restored, setRestored] = useState(false);
  useEffect(() => {
    const saved = readPreferences(document.cookie);
    updateLocale(saved.locale);
    updateTheme(saved.theme);
    setRestored(true);
  }, []);
  const setLocale = useCallback((next: Locale) => {
    if (isLocale(next)) updateLocale(next);
  }, []);
  const setTheme = useCallback((next: Theme) => {
    if (isTheme(next)) updateTheme(next);
  }, []);
  useEffect(() => {
    if (!restored) return;
    document.documentElement.lang = locale;
    document.cookie = `outcomia_locale=${locale}; Path=/; Max-Age=31536000; SameSite=Lax`;
  }, [locale, restored]);
  useEffect(() => {
    if (!restored) return;
    document.documentElement.dataset.theme = theme;
    document.cookie = `outcomia_theme=${theme}; Path=/; Max-Age=31536000; SameSite=Lax`;
  }, [theme, restored]);
  const t = useCallback(
    (
      source: string,
      values?: Record<string, string | number | boolean | null | undefined>,
    ) => interpolate(message(locale, source), values),
    [locale],
  );
  const value = useMemo(
    () => ({ locale, theme, setLocale, setTheme, t }),
    [locale, theme, setLocale, setTheme, t],
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
export function useI18n(): Preferences {
  const context = useContext(Context);
  if (!context) throw new Error("PreferencesProvider is missing");
  return context;
}
