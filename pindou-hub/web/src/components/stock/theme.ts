// 外观偏好：跟随系统 / 浅色 / 深色，存在 localStorage（读写都 try/catch）。
export type ThemePref = "system" | "light" | "dark";
const KEY = "pindou-theme";
export const THEME_COLOR_LIGHT = "#f4f0e6";
export const THEME_COLOR_DARK = "#171512";

export function readTheme(): ThemePref {
  try { const v = localStorage.getItem(KEY); return v === "light" || v === "dark" ? v : "system"; } catch { return "system"; }
}
export function themeColorFor(pref: ThemePref, systemDark: boolean): string {
  if (pref === "light") return THEME_COLOR_LIGHT;
  if (pref === "dark") return THEME_COLOR_DARK;
  return systemDark ? THEME_COLOR_DARK : THEME_COLOR_LIGHT;
}
export function syncThemeColorMeta(pref: ThemePref): void {
  if (typeof document === "undefined" || !document.head) return;
  const metas = Array.from(document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]'));
  if (pref === "system") {
    for (const m of metas) {
      if (m.hasAttribute("data-dynamic-theme-color")) m.remove();
      else if (m.media.includes("dark")) m.content = THEME_COLOR_DARK;
      else if (m.media.includes("light")) m.content = THEME_COLOR_LIGHT;
    }
    return;
  }
  const color = pref === "dark" ? THEME_COLOR_DARK : THEME_COLOR_LIGHT;
  for (const m of metas) {
    if (!m.hasAttribute("data-dynamic-theme-color")) m.content = color;
  }
  let dyn = document.querySelector<HTMLMetaElement>('meta[name="theme-color"][data-dynamic-theme-color]');
  if (!dyn) {
    dyn = document.createElement("meta");
    dyn.name = "theme-color";
    dyn.setAttribute("data-dynamic-theme-color", "1");
    document.head.appendChild(dyn);
  }
  dyn.content = color;
}
export function applyTheme(pref: ThemePref): void {
  if (typeof document !== "undefined") {
    if (pref === "system") delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = pref;
    syncThemeColorMeta(pref);
  }
}
export function saveTheme(pref: ThemePref): void {
  applyTheme(pref);
  try { if (pref === "system") localStorage.removeItem(KEY); else localStorage.setItem(KEY, pref); } catch { /* 隐私模式 */ }
}
/** 启动时调用一次即可恢复上次选择。 */
export function applyStoredTheme(): void { applyTheme(readTheme()); }
