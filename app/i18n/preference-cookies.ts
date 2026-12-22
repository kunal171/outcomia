import { isLocale, isTheme } from "./config";

export const DEFAULT_LOCALE = "en";
export const DEFAULT_THEME = "dark";

/** Read only the public display preferences from the browser's cookies. */
export function readPreferences(cookies: string) {
  const pairs = cookies.split(";").map((pair) => pair.trim());
  function preference(name: "locale" | "theme") {
    for (const prefix of ["outcomia", "tidebook"]) {
      const key = `${prefix}_${name}=`;
      const pair = pairs.find((entry) => entry.startsWith(key));
      if (pair !== undefined) return pair.slice(key.length);
    }
  }
  const locale = preference("locale");
  const theme = preference("theme");
  return {
    locale: isLocale(locale) ? locale : DEFAULT_LOCALE,
    theme: isTheme(theme) ? theme : DEFAULT_THEME,
  };
}

/** Apply the allowed theme before paint while the HTML stays cacheable. */
export const themeBeforePaint = `(() => {
  const pairs = document.cookie.split(";").map((pair) => pair.trim());
  const read = (key) => pairs.find((pair) => pair.startsWith(key))?.slice(key.length);
  const theme = read("outcomia_theme=") ?? read("tidebook_theme=");
  if (theme === "dark" || theme === "light" || theme === "system") {
    document.documentElement.dataset.theme = theme;
  }
})();`;
