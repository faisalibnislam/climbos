// Whether an address is a page of climbOS's own app. The assistant opens pages, and what it reads was written by websites strangers made.
const BASE = "https://own.invalid";
/** The page's path and search, or null for anything else. A path is read as a browser reads it first, so /app/..//elsewhere is what it leads to. */
export function ownPage(path: unknown): string | null {
  if (typeof path !== "string" || path.length > 300 || !path.startsWith("/app") || !URL.canParse(path, BASE)) return null;
  const u = new URL(path, BASE);
  return u.origin === BASE && /^\/app(\/[\w.-]{1,120}){0,4}\/?$/.test(u.pathname) && !/[\\\s]/.test(path) ? u.pathname + u.search : null;
}
/** The same without what follows the ?, for words that go to Claude: an address can be made by anyone who sends a link. */
export const pageName = (path: unknown): string => ownPage(path)?.split("?")[0] ?? "/app";
