// Light, dark or the device's own choice. Kept in a cookie so the server draws the right colours on the first paint.
export type Theme = "system" | "light" | "dark";
export const THEMES: Theme[] = ["light", "dark", "system"];
export const themeTitle: Record<Theme, string> = { light: "Light", dark: "Dark", system: "Same as your device" };

export const currentTheme = (): Theme => (document.documentElement.dataset.theme as Theme | undefined) ?? "system";
export function setTheme(t: Theme) {
  document.cookie = `theme=${t}; path=/; max-age=31536000; samesite=lax`;
  if (t === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = t;
}
