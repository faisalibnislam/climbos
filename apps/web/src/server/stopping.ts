// The pages at the end of a link in an email: stop it, or choose what to get. They carry the team's own name and colour. Opening one changes nothing: mail programs open links by themselves. Works on a team's own address too (see proxy.ts).
import "server-only";
import { escapeHtml as e } from "@climbos/engine";
import { cloud, CloudError } from "./cloud";
import { ipOf } from "./session";

type Params = { params: Promise<{ token: string }> };
type About = NonNullable<Awaited<ReturnType<typeof read>>>;
const TOKEN = /^[\w-]{20,100}(\.[\w-]{1,100})?$/, read = (token: string) => cloud("preferences.get", { token });
const WHY = [["often", "Too many emails"], ["useless", "Not useful any more"], ["never", "I never signed up"], ["other", "Something else"]] as const;
/** Black or white words on the team's colour, whichever reads better. */
function inkOn(hex: string) { const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as [number, number, number]; return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.4 ? "#111" : "#fff"; }
function page(a: About | null, body: string, status = 200) {
  const own = a?.color && /^#[0-9a-f]{6}$/i.test(a.color) ? a.color : null, back = own ?? "light-dark(#2c3a25,#d5e8c8)", ink = own ? inkOn(own) : "light-dark(#fff,#161815)", dev = process.env.NODE_ENV !== "production";
  return new Response(`<!doctype html><html lang=en><meta charset=utf-8><meta name=viewport content="width=device-width, initial-scale=1"><title>${a ? `Email from ${e(a.company)}` : "Email"}</title><style>:root{color-scheme:light dark}*{box-sizing:border-box}body{font:16px/1.5 system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;padding:24px;background:light-dark(#f4f5f1,#161815);color:light-dark(#161815,#f1f2ee)}main{width:100%;max-width:440px}img{display:block;max-height:40px;max-width:200px;margin:0 0 24px}.who{font-weight:600;margin:0 0 24px}h1{font-size:22px;line-height:1.3;margin:0 0 8px}p{margin:0 0 20px}small,.soft{font-size:14px;color:light-dark(#5d6158,#a9ada3)}button{font:inherit;font-weight:600;min-height:44px;padding:10px 18px;border:0;border-radius:10px;background:${back};color:${ink};cursor:pointer}button.quiet{background:none;color:inherit;border:1px solid light-dark(#c9ccc3,#4a4e46)}button:focus-visible,a:focus-visible,input:focus-visible{outline:3px solid light-dark(#7a9a66,#9fbd8b);outline-offset:2px}a{color:inherit}form{margin:0 0 16px}label{display:flex;gap:12px;padding:12px 0;border-bottom:1px solid light-dark(#dcdfd6,#32362f);cursor:pointer}label b{display:block;font-weight:600}input{width:20px;height:20px;margin:2px 0 0;flex:none;accent-color:${own ?? "auto"}}fieldset{border:0;margin:0 0 20px;padding:0}legend{padding:0;margin:0 0 4px;font-weight:600}footer{margin-top:32px}</style><main>${a ? (a.logo ? `<img src="${e(a.logo)}" alt="${e(a.company)}">` : `<p class=who>${e(a.company)}</p>`) : ""}${body}${a?.postal ? `<footer><small>${e(a.company)}, ${e(a.postal).replace(/\r?\n/g, ", ")}</small></footer>` : ""}</main>`, {
    status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex", "referrer-policy": "no-referrer", "x-content-type-options": "nosniff", "content-security-policy": `default-src 'none'; img-src https:${dev ? " http://127.0.0.1:*" : ""}; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'` },
  });
}
const gone = () => page(null, "<h1>This link no longer works</h1><p>Open the newest email you got and use the link at the bottom of it.</p>", 404), example = () => page(null, "<h1>This was a test email</h1><p>In a real one, this page lets people stop your email or choose what they get. Nothing was changed.</p>");
const hidden = (go: string) => `<input type=hidden name=go value=${go}>`, home = (token: string) => `/u/${e(token)}`, prefs = (token: string) => `${home(token)}/preferences`;
const stopped = (a: About, token: string, ask = true) => page(a, `<h1>You’re unsubscribed</h1><p>${e(a.company)} won’t send email to ${e(a.email)} any more.</p>${ask ? `<form method=post action="${home(token)}">${hidden("why")}<fieldset><legend>Why? You don’t have to say.</legend>${WHY.map(([id, t]) => `<label><input type=radio name=why value=${id} required><span>${t}</span></label>`).join("")}</fieldset><button class=quiet>Send</button></form>` : "<p>Thanks for saying why.</p>"}<form method=post action="${home(token)}">${hidden("again")}<button class=quiet>That was a mistake. Subscribe again</button></form>`);
const ask = (a: About, token: string) => page(a, `<h1>Stop email from ${e(a.company)}?</h1><p>You won’t get any more of it at ${e(a.email)}.</p><form method=post action="${home(token)}">${hidden("stop")}<button>Unsubscribe</button></form>${a.topics.length ? `<p class=soft><a href="${prefs(token)}">Choose what you get instead</a></p>` : ""}`);
const choose = (a: About, token: string, said = "") => !a.topics.length ? (a.stopped ? stopped(a, token) : ask(a, token)) : page(a, `<h1>Choose what you get</h1><p>Email from ${e(a.company)} to ${e(a.email)}.</p>${said ? `<p role=status><b>${said}</b></p>` : a.stopped ? "<p>You’re unsubscribed from everything now. Tick what you want to get again.</p>" : ""}<form method=post action="${prefs(token)}">${hidden("save")}<fieldset><legend class=soft>Topics</legend>${a.topics.map((t) => `<label><input type=checkbox name=on value="${e(t.id)}"${t.on ? " checked" : ""}><span><b>${e(t.name)}</b>${t.about ? `<small>${e(t.about)}</small>` : ""}</span></label>`).join("")}</fieldset><button>Save</button></form>${a.stopped ? "" : `<form method=post action="${home(token)}">${hidden("stop")}<button class=quiet>Unsubscribe from everything</button></form>`}`);

export async function show({ params }: Params, what: "stop" | "choose") {
  const { token } = await params;
  if (token === "example") return example();
  const a = TOKEN.test(token) ? await read(token) : null;
  return !a ? gone() : what === "choose" ? choose(a, token) : a.stopped ? stopped(a, token) : ask(a, token);
}
export async function act(request: Request, { params }: Params) {
  const { token } = await params;
  if (token === "example") return example();
  if (!TOKEN.test(token)) return gone();
  if (Number(request.headers.get("content-length") ?? 0) > 10_000) return page(null, "<h1>That didn’t work</h1><p>Go back and try again.</p>", 413);
  const form = await request.formData().catch(() => null), go = form?.get("go"), who = { token, ip: ipOf(request.headers) };
  try {
    if (go === "stop" || form?.get("List-Unsubscribe") === "One-Click") await cloud("preferences.stop", who);
    else if (go === "again") await cloud("preferences.again", who);
    else if (go === "why") { const why = WHY.find(([id]) => id === form?.get("why"))?.[0]; if (why) await cloud("preferences.reason", { ...who, why }); }
    else if (go === "save") await cloud("preferences.save", { ...who, on: (form?.getAll("on") ?? []).filter((x) => typeof x === "string").slice(0, 100) });
    const a = await read(token);
    if (!a) return gone();
    if (a.stopped) return stopped(a, token, go !== "why");
    return go === "save" ? choose(a, token, "Saved.") : go === "again" ? page(a, `<h1>You’re subscribed again</h1><p>${e(a.company)} can send email to ${e(a.email)}.</p>${a.topics.length ? `<p class=soft><a href="${prefs(token)}">Choose what you get</a></p>` : ""}`) : ask(a, token);
  } catch (x) {
    if (!(x instanceof CloudError)) throw x;
    return page(null, `<h1>That didn’t work</h1><p>${e(x.message)}</p>`, x.code === "not_found" ? 404 : x.code === "invalid" ? 400 : 429);
  }
}
