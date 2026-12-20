import { redirect } from "next/navigation";
import { cloud, CloudError, site } from "@/server/cloud";
import { token } from "@/server/session";
import { Connect } from "@/screens/connect";
import { Empty } from "@/ui/kit";

export const metadata = { title: "Connect an app" };
const SCOPES = ["runs:read", "runs:write", "branding:read", "emails:read", "emails:write", "workspace:write", "crm:read", "crm:write"] as const;

/** Where a chat app sends someone to let it use climbOS. */
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams, p = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, Array.isArray(v) ? (v[0] ?? "") : (v ?? "")])) as Record<string, string>, t = await token();
  const me = t ? await cloud("auth.me", { token: t }).catch(() => null) : null;
  if (!t || me?.stage !== "full") redirect(`/sign-in?next=${encodeURIComponent(`/connect?${new URLSearchParams(p)}`)}`);
  let app: { name: string };
  // Until the app and its address are known to match, nothing is sent back to that address.
  try { app = await cloud("keys.client", { token: t, client: p.client_id ?? "", redirect: p.redirect_uri ?? "" }); } catch (e) { return <Empty icon="circle-exclamation" title="This app can’t be connected" text={e instanceof CloudError ? e.message : "climbOS had a problem. Try again in a minute."} />; }
  if (p.response_type !== "code" || p.code_challenge_method !== "S256" || !p.code_challenge) return <Empty icon="circle-exclamation" title="This app can’t be connected" text="Its request is missing something climbOS needs." />;
  const asked = SCOPES.filter((s) => (p.scope ?? "").split(" ").includes(s));
  return <Connect app={app.name} client={p.client_id!} redirect={p.redirect_uri!} challenge={p.code_challenge} state={p.state ?? null} scopes={asked.length ? asked : [...SCOPES]} teams={me.teams} team={me.team} email={me.email} issuer={site()} />;
}
