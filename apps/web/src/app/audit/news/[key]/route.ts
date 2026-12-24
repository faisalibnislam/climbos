// Someone outside a team says yes to hearing about its audit requests. Opening the page changes nothing.
import { escapeHtml as e } from "@climbos/engine";
import { later, plainPage } from "@/lib/plain-page";
import { cloud } from "@/server/cloud";
import { lost } from "@/server/lost";

type Params = { params: Promise<{ key: string }> };
const orLater = (work: Promise<Response>) => work.catch((x: unknown) => { lost("audit news", x); return later(); });
export const GET = (_: Request, __: Params) => plainPage("Get audit requests by email?", "<p>You’ll get a message when someone asks for an audit, and when one is ready.</p><form method=post><button>Yes, send them</button></form>");
export const POST = (_: Request, { params }: Params) => orLater((async () => {
  const { key } = await params, team = /^[\w-]{20,64}$/.test(key) ? await cloud("intake.hear", { key }) : null;
  return team ? plainPage("You’ll hear about audit requests", `<p>${e(team.company)} can stop these emails at any time.</p>`, { from: team.company, color: team.color }) : plainPage("This link was used already", "<p>There is nothing more to do.</p>", { status: 404 });
})());
