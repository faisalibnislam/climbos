import { redirect } from "next/navigation";
import { cloud } from "@/server/cloud";
import { token } from "@/server/session";
import { SignIn } from "@/screens/sign-in";

export const metadata = { title: "Sign in" };
/** Only paths on this site. */
const safe = (next: unknown) => (typeof next === "string" && /^\/(app|connect)([/?]|$)/.test(next) ? next : "/app");

export default async function Page({ searchParams }: { searchParams: Promise<{ next?: string; new?: string }> }) {
  const p = await searchParams, t = await token(), next = safe(p.next);
  const me = t ? await cloud("auth.me", { token: t }).catch(() => null) : null;
  if (me?.stage === "full") redirect(next);
  return <SignIn next={next} isNew={p.new !== undefined} start={me ? { stage: me.stage as "setup" | "second", email: me.email, needsName: me.needsName! } : null} />;
}
