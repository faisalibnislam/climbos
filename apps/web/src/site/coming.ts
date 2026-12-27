// Which pages are public. A page about a type of test nobody can start yet doesn't exist: no address, no menu entry, no line in the sitemap. The types' own COMING list decides, and nothing else.
import { startable } from "@climbos/engine";
import { PAGES, page, type Page, type Path } from "./pages";

/** Whether a page may be shown now. */
export const isOpen = (p: Page): boolean => (p.waits ?? []).every(startable);
export const openPages = (): Page[] => (PAGES as readonly Page[]).filter(isOpen);
/** The addresses that waited for a type and are open. The menus are drawn in the browser, which can't ask the engine, so the layout hands them over. */
export const arrived = (): Path[] => openPages().filter((p) => p.waits).map((p) => p.path as Path);
/** What people wonder about films and sound, on the home page and in Questions. Said only while those can be tested. */
export const HEARD = ["Do they really watch a video or hear a song?", "Not the way you do. An AI listens once and writes down what is heard. Listeners read that description, and viewers also see pictures from the film. That shows where people would leave and what they didn’t follow. It can’t judge a mix, a voice or a performance."] as const;
/** A page as it is now: some say more once there is more to say. */
export const now = (path: Path): Page => { const p = page(path); return p.later && arrived().length ? { ...p, ...p.later } : p; };
