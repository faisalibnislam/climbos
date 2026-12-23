// Stops emailed reports for one address. Opening the link changes nothing: mail programs open links by themselves. Works on a team's own address too (see proxy.ts).
import { escapeHtml as e } from "@climbos/engine";
import { cloud } from "@/server/cloud";

const page = (body: string, status = 200) => new Response(`<!doctype html><html lang=en><meta charset=utf-8><meta name=viewport content="width=device-width, initial-scale=1"><title>Emailed reports</title><style>:root{color-scheme:light dark}body{font:16px/1.5 system-ui,sans-serif;display:grid;place-items:center;min-height:90vh;margin:0;padding:24px;background:light-dark(#f4f5f1,#161815);color:light-dark(#161815,#f1f2ee)}main{max-width:420px;text-align:center}h1{font-size:22px;margin:0 0 8px}p{margin:0 0 20px}button{font:inherit;font-weight:600;padding:10px 18px;border:0;border-radius:10px;background:light-dark(#2c3a25,#d5e8c8);color:light-dark(#fff,#161815);cursor:pointer}button:focus-visible{outline:3px solid light-dark(#7a9a66,#9fbd8b);outline-offset:2px}</style><main>${body}</main>`, {
  status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex", "referrer-policy": "no-referrer", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'" },
});
type Params = { params: Promise<{ client: string }> };
const find = async (params: Params["params"]) => { const { client } = await params; return /^[\w-]{20,64}$/.test(client) ? { client, mailing: await cloud("folders.mailing", { client }) } : { client: "", mailing: null }; };
const gone = () => page("<h1>This link isn’t in use any more</h1><p>You won’t get reports from it.</p>", 404), over = (from: string) => page(`<h1>You won’t get these emails any more</h1><p>${e(from)} can still send you a link to a report.</p>`);

/** climbOS's own trouble: say so, or the person thinks the emails have stopped. */
const orLater = (work: Promise<Response>) => work.catch((e: unknown) => { console.error("stop emails", e instanceof Error ? e.message : e); return page("<h1>This page can’t be loaded right now</h1><p>Nothing has changed. Try again in a minute.</p>", 503); });

export const GET = (_: Request, { params }: Params) => orLater((async () => {
  const { mailing } = await find(params);
  return !mailing ? gone() : mailing.stopped ? over(mailing.from) : page(`<h1>Stop emailed reports?</h1><p>${e(mailing.from)} sends you website reports by email.</p><form method=post><button>Stop these emails</button></form>`);
})());
export const POST = (_: Request, { params }: Params) => orLater((async () => {
  const { client, mailing } = await find(params);
  if (!mailing) return gone();
  await cloud("folders.stopMail", { client });
  return over(mailing.from);
})());
