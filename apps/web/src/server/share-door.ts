// The door of a shared link that has a password: the page that asks for it, the form it sends, and the cookie of whoever was let in. No scripts, as on every shared page.
// The backend checks the pass at each read, so nothing here decides who sees what.
import "server-only";
import { brandParts, escapeHtml as e, lookOn } from "@climbos/engine";
import { readable } from "@climbos/engine/brand";
import { inLook } from "@/lib/plain-page";
import { cloud } from "./cloud";
import { brandOf } from "./report";
import { ipOf } from "./session";

/** For one link only: its path is the link's own, and what it holds is of no use at another. As long as the backend's STAYS. */
const NAME = "link-pass", TWELVE_HOURS = 43_200;
/** More than any password with its field's name, and little enough to read. */
const MOST = 2000;

/** Where a link lives: at the root of a team's own address, under /r/ on climbOS's. */
export const pathOf = (share: string, host: string | null) => (host ? `/${share}` : `/r/${share}`);
/** The same with its host in front, for what has to open from anywhere. */
export const fullOf = (request: Request, { share, host }: { share: string; host: string | null }) => (host ? `https://${host}` : new URL(request.url).origin) + pathOf(share, host);
/** What this visitor was given for a password, as the backend takes it. Anything that can't be a pass is left out. */
export function passOf(request: Request): { pass?: string } {
  const found = (request.headers.get("cookie") ?? "").split(/; */).flatMap((c) => /^link-pass=(\d{13}\.[\w-]{43})$/.exec(c)?.[1] ?? [])[0];
  return found ? { pass: found } : {};
}

type Said = "ask" | "wrong" | "many";
const TOLD: Record<Said, { status: number; text: string }> = { ask: { status: 200, text: "" }, wrong: { status: 403, text: "That password isn’t right. Try again." }, many: { status: 429, text: "Too many wrong passwords. Try again in an hour." } };
/** What the form adds to the page in a team's look. */
const FORM = "label{display:block;font-weight:600;margin-bottom:6px}input{display:block;width:100%;height:46px;padding:0 12px;margin-bottom:14px;font:inherit;color:var(--text);background:var(--bg);border:1px solid var(--muted);border-radius:8px}input:focus-visible{outline:3px solid var(--accent);outline-offset:2px}p.no{font-weight:600;color:light-dark(#b3261e,#ffb4ab)}";
/** Asks for the password under the team's name, logo and color, or in its whole look when it has one. `at` is the page's own address, which serves the team's icon. It says nothing about what is behind it, not even what kind of page that is. */
export async function askFor(stored: Parameters<typeof brandOf>[0], said: Said, at: string) {
  const brand = await brandOf(stored, at), color = brand && /^#[0-9a-f]{6}$/i.test(brand.color) ? brand.color : null, { status, text } = TOLD[said];
  // Logos are drawn for a light page, so a branded one stays light.
  const css = `:root{color-scheme:${brand ? "light" : "light dark"}}*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;font:16px/1.5 Inter,system-ui,sans-serif;background:light-dark(#f4f5f1,#161815);color:light-dark(#161815,#f1f2ee)}main{width:100%;max-width:400px;padding:28px 24px;border-radius:12px;background:light-dark(#fff,#20231f);border:1px solid light-dark(#dfe2da,#383c36);border-top:4px solid ${color ?? "light-dark(#2c3a25,#d5e8c8)"}}.who{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;margin:0 0 20px;font-weight:600;overflow-wrap:anywhere}.who img{display:block;max-width:200px;max-height:44px}h1{font-size:20px;line-height:1.3;margin:0 0 4px}p{margin:0 0 16px;color:light-dark(#565b51,#b4b9ae)}p.no{color:light-dark(#b3261e,#ffb4ab)}label{display:block;font-weight:600;margin-bottom:6px}input{display:block;width:100%;height:44px;padding:0 12px;font:inherit;color:inherit;background:light-dark(#fff,#161815);border:1px solid light-dark(#8b9085,#7d8277);border-radius:8px}button{display:block;width:100%;height:44px;margin-top:12px;font:inherit;font-weight:600;border:0;border-radius:8px;cursor:pointer;background:${color ?? "light-dark(#2c3a25,#d5e8c8)"};color:${color ? readable(color) : "light-dark(#fff,#161815)"}}input:focus-visible,button:focus-visible{outline:3px solid light-dark(#161815,#f1f2ee);outline-offset:2px}`;
  const who = brand ? `<div class=who>${brand.logo ? `<img alt="" src="${e(brand.logo)}">` : ""}<span>${e(brand.company)}</span></div>` : "";
  const form = `<p id=how${text ? " class=no role=alert" : ""}>${text || "You get it from whoever sent you the link."}</p><form method=post><label for=password>Password</label><input id=password name=password type=password required maxlength=100 autocomplete=off autofocus aria-describedby=how${said === "wrong" ? " aria-invalid=true" : ""}><button>Open</button></form>`, look = lookOn(brand), parts = brandParts(brand, { made: "" });
  // A page in the look has the rule inside it too, and the icon is a file of this address.
  const html = look ? inLook("This page needs a password", form, parts, look.color.button, FORM).replace("img-src data:", "img-src 'self' data:") : `<!doctype html><html lang=en><meta charset=utf-8><meta name=viewport content="width=device-width, initial-scale=1">${parts.meta(brand?.company ?? "")}<title>${brand ? `${e(brand.company)}: ` : ""}Password needed</title><style>${css}</style><main>${who}<h1>This page needs a password</h1>${form}</main>`;
  return new Response(html, {
    status, headers: {
      "content-type": "text/html; charset=utf-8", "cache-control": "private, no-store", "x-robots-tag": "noindex, nofollow", "x-content-type-options": "nosniff", ...(said === "many" ? { "retry-after": "3600" } : {}),
      // Not "no-referrer", as on the other shared pages: a browser would then keep from us where the form comes from.
      "referrer-policy": "same-origin", "content-security-policy": `${parts.rule.replace("img-src data:", "img-src 'self' data:")}; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
    },
  });
}

/** Whether the form was sent from this very address. Another website could otherwise use up a link's tries through its visitors. */
function fromHere(request: Request) {
  const site = request.headers.get("sec-fetch-site"), origin = request.headers.get("origin");
  if (site) return site === "same-origin";
  return origin !== null && URL.canParse(origin) && new URL(origin).host === request.headers.get("host");
}
async function typed(request: Request) {
  if (!(request.headers.get("content-type") ?? "").startsWith("application/x-www-form-urlencoded") || Number(request.headers.get("content-length") ?? 0) > MOST) return "";
  const body = await request.text();
  return body.length > MOST ? "" : (new URLSearchParams(body).get("password") ?? "");
}
/** Goes on to the page itself, so that loading it again doesn't send the password again. */
export const goTo = (to: string, more: Record<string, string> = {}) => new Response(null, { status: 303, headers: { location: to, "cache-control": "private, no-store", ...more } });
/** The form was sent. Null when there is no such link. `to` is where it goes on once it is open. */
export async function letIn(request: Request, at: { share: string; host: string | null }, to: string): Promise<Response | null> {
  const password = fromHere(request) ? await typed(request) : "", got = password.trim() ? await cloud("links.enter", { ...at, password, ip: ipOf(request.headers) }) : ({ ok: false, why: "wrong" } as const);
  if (got.ok) return goTo(to, { "set-cookie": `${NAME}=${got.pass}; Path=${pathOf(at.share, at.host)}; Max-Age=${TWELVE_HOURS}; HttpOnly; Secure; SameSite=Lax` });
  if (got.why === "gone") return null;
  if (got.why === "open") return goTo(to);
  // Asked without the pass, whichever has the link answers with its team's look alone.
  for (const kind of ["shares.view", "reviews.view", "desk.view"] as const) { const found = await cloud(kind, at); if (found) return "locked" in found ? await askFor(found.brand, got.why, fullOf(request, at)) : goTo(to); }
  return null;
}
