// Runs before the first paint, in the Next.js root layout (app/layout.tsx) and
// the desktop bundle's index.html (vite.desktop.config.ts): the theme someone
// chose (light or dark; no cookie means follow the system) and whether their
// sidebar is collapsed, both from cookies the app keeps in step with their
// settings. Without it a dark theme or a collapsed sidebar would flash the
// default first. climbOS for Mac draws no title bar: the window buttons float
// over the sidebar, and <html data-desktop="mac"> carries the Mac-only CSS
// (app/mac.css). The app's own boot script sets it too (desktop/bridge.rs);
// this covers the interface before that script exists (older shells).
export function beforePaintScript(macApp: boolean): string {
  const mac = macApp ? `if(/Macintosh/.test(navigator.userAgent))r.dataset.titlebar="overlay";if(window.__TAURI_INTERNALS__&&/Macintosh/.test(navigator.userAgent))r.dataset.desktop="mac";` : "";
  return `try{var c=document.cookie,r=document.documentElement,t=/(?:^|; )climbos-theme=(light|dark)/.exec(c);if(t)r.dataset.theme=t[1];if(/(?:^|; )climbos-sidebar=c/.test(c))r.dataset.sidebar="c";${mac}}catch(e){}`;
}
