// The link in the email that confirms an address: pressing the button starts the audit. It works on climbOS's address and on the team's own (see proxy.ts). Opening the page changes nothing, since mail programs open links by themselves.
import { escapeHtml as e } from "@climbos/engine";
import { later, plainPage } from "@/lib/plain-page";
import { hostIn, pageOf } from "@/server/audit-page";
import { cloud, CloudError } from "@/server/cloud";
import { begin } from "@/server/intake";
import { lost } from "@/server/lost";

type Params = { params: Promise<{ secret: string }> };
const ok = (s: string) => /^[\w-]{20,64}$/.test(s);
const gone = () => plainPage("This link was used already", "<p>Your audit is on its way, or the link has ended. You’ll get an email when it’s ready.</p>", { status: 404 });
const orLater = (work: Promise<Response>) => work.catch((x: unknown) => { if (x instanceof CloudError && x.code === "not_found") return gone(); lost("audit link", x); return later(); });

export const GET = (request: Request, { params }: Params) => orLater((async () => {
  const { secret } = await params, host = hostIn(request), a = ok(secret) ? await cloud("intake.look", { secret, host }) : null;
  return a ? pageOf(a, "Start your audit", `<p>Of <b>${e(a.about)}</b>. You’ll get the result by email.</p><form method=post><button>Start my audit</button></form>`) : gone();
})());
export const POST = (request: Request, { params }: Params) => orLater((async () => {
  const { secret } = await params, host = hostIn(request), a = ok(secret) ? await cloud("intake.look", { secret, host }) : null;
  if (!a) return gone();
  const { state, go } = await cloud("intake.confirm", { secret, host });
  if (go) begin(go);
  return pageOf(a, state === "checking" ? "Your audit has started" : "Your request is in", `<p>${state === "checking" ? "We’ll email you when it’s ready, usually within an hour. You can close this page." : "We’ll start it soon and email you when it’s ready. You can close this page."}</p>`, state === "checking");
})());
