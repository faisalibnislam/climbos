// The launch and sign-in screens feel like the app too (the interface's rules: apps/web/src/desktop/shell/app-feel.ts):
// no web view right-click menu outside text fields and selected text, no reload or zoom keys, no dragging images or
// links out. climbOS Dev (marked data-climbos-dev by the shell, src-tauri/src/app_feel.rs) keeps the menu and ⌘R.

const EDITABLE = "input, textarea, select, [contenteditable]:not([contenteditable='false'])";
const dev = (doc: Document) => doc.documentElement.hasAttribute("data-climbos-dev");

export function installLaunchFeel(doc: Document = document): () => void {
  const win = doc.defaultView ?? window;
  const onContextMenu = (e: MouseEvent) => {
    if (dev(doc)) return;
    const el = e.target instanceof win.Element ? e.target : null;
    const selected = !!win.getSelection()?.toString().trim();
    if (el?.closest(EDITABLE) || selected) return;
    e.preventDefault();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    const cmd = e.metaKey || e.ctrlKey;
    const reload = key === "F5" || (cmd && key === "r");
    const zoom = cmd && !e.altKey && ["=", "+", "-", "_", "0"].includes(key);
    if (reload && dev(doc) && !e.shiftKey) return;
    if (reload || zoom) e.preventDefault();
  };
  const onDragStart = (e: DragEvent) => {
    const el = e.target instanceof win.Element ? e.target : null;
    if (el?.closest("a[href], img, svg") && !el.closest('[draggable="true"]')) e.preventDefault();
  };
  doc.addEventListener("contextmenu", onContextMenu);
  win.addEventListener("keydown", onKeyDown, true);
  doc.addEventListener("dragstart", onDragStart, true);
  return () => {
    doc.removeEventListener("contextmenu", onContextMenu);
    win.removeEventListener("keydown", onKeyDown, true);
    doc.removeEventListener("dragstart", onDragStart, true);
  };
}
