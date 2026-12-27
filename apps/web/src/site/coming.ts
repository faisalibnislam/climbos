// Which pages are public. A page about a type of test nobody can start yet doesn't exist: no address, no menu entry, no line in the sitemap. The types' own COMING list decides, and nothing else.
import { startable } from "@climbos/engine";
import { PAGES, page, type Page, type Path } from "./pages";

/** Whether a page may be shown now. */
export const isOpen = (p: Page): boolean => (p.waits ?? []).every(startable);
export const openPages = (): Page[] => (PAGES as readonly Page[]).filter(isOpen);
/** The addresses that waited for a type and are open. The menus are drawn in the browser, which can't ask the engine, so the layout hands them over. */
export const arrived = (): Path[] => openPages().filter((p) => p.waits).map((p) => p.path as Path);
/** A page as it is now: some say more once there is more to say. */
export const now = (path: Path): Page => { const p = page(path); return p.later && arrived().length ? { ...p, ...p.later } : p; };
