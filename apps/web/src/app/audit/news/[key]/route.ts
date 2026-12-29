// Someone outside a team says yes to hearing about its audit requests. Opening the page changes nothing. It works on climbOS's address and on the team's own (see proxy.ts).
import { escapeHtml as e } from "@climbos/engine";
import { later, plainPage } from "@/lib/plain-page";
import { hostIn, pageOf } from "@/server/audit-page";
import { cloud } from "@/server/cloud";
import { lost } from "@/server/lost";

type Params = { params: Promise<{ key: string }> };
const orLater = (work: Promise<Response>) => work.catch((x: unknown) => { lost("audit news", x); return later(); });
const ok = (s: string) => /^[\w-]{20,64}$/.test(s), gone = () => plainPage("This link was used already", "<p>There is nothing more to do.</p>", { status: 404 });
export const GET = (request: Request, { params }: Params) => orLater((async () => {
  const { key } = await params, team = ok(key) ? await cloud("intake.hears", { key, host: hostIn(request) }) : null;
  return team ? pageOf(team, "Get audit requests by email?", "<p>You’ll get a message when someone asks for an audit, and when one is ready.</p><form method=post><button>Yes, send them</button></form>") : gone();
})());
export const POST = (request: Request, { params }: Params) => orLater((async () => {
  const { key } = await params, team = ok(key) ? await cloud("intake.hear", { key, host: hostIn(request) }) : null;
  return team ? pageOf(team, "You’ll hear about audit requests", `<p>${e(team.company)} can stop these emails at any time.</p>`) : gone();
})());
