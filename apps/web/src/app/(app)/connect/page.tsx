import { redirect } from "next/navigation";
import { cloud, CloudError, site } from "@/server/cloud";
import { token } from "@/server/session";
import { ASKS, askedFor, type TestScope } from "@/lib/scopes";
import { Connect, ConnectAudits } from "@/screens/connect";
import { Empty } from "@/ui/kit";

export const metadata = { title: "Connect an app" };

/** Where an app sends someone to let it use climbOS: a chat app for tests, or another website for audit requests. */
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams, p = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, Array.isArray(v) ? (v[0] ?? "") : (v ?? "")])) as Record<string, string>, t = await token();
  const me = t ? await cloud("auth.me", { token: t }).catch(() => null) : null;
  if (!t || me?.stage !== "full") redirect(`/sign-in?next=${encodeURIComponent(`/connect?${new URLSearchParams(p)}`)}`);
  let app: { name: string };
  // Until the app and its address are known to match, nothing is sent back to that address.
  try { app = await cloud("keys.client", { token: t, client: p.client_id ?? "", redirect: p.redirect_uri ?? "" }); } catch (e) { return <Empty fill icon="circle-exclamation" title="This app can’t be connected" text={e instanceof CloudError ? e.message : "climbOS had a problem. Try again in a minute."} />; }
  if (p.response_type !== "code" || p.code_challenge_method !== "S256" || !p.code_challenge) return <Empty fill icon="circle-exclamation" title="This app can’t be connected" text="Its request is missing something climbOS needs." />;
  const scopes = askedFor(p.scope, p.resource), ask = { app: app.name, client: p.client_id!, redirect: p.redirect_uri!, challenge: p.code_challenge, state: p.state ?? null, issuer: site() };
  if (scopes[0] !== ASKS) return <Connect {...ask} scopes={scopes as TestScope[]} teams={me.teams} team={me.team} email={me.email} />;
  // Only an owner or admin may allow this. Each of their teams may have had this app before, with a limit of its own.
  const mine = me.teams.filter((x) => x.role === "owner" || x.role === "admin");
  return <ConnectAudits {...ask} me={me} teams={await Promise.all(mine.map(async (x) => ({ id: x.id, name: x.name, role: x.role, ...(await cloud("intake.ofApp", { token: t, team: x.id, client: ask.client, redirect: ask.redirect })) })))} />;
}
