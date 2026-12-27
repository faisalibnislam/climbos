import localFont from "next/font/local";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { cloud, CloudError } from "@/server/cloud";
import { googleOn } from "@/server/google";
import { isMacApp, macTakesGoogle, token } from "@/server/session";
import { SignIn } from "@/screens/sign-in";

const reckless = localFont({ src: "../../fonts/reckless/RecklessNeue-Regular.woff2", weight: "400", variable: "--font-reckless", display: "swap", adjustFontFallback: "Times New Roman" });

export const metadata = { title: "Sign in" };
/** Only paths on this site. */
const safe = (next: unknown) => (typeof next === "string" && /^\/(app|connect)([/?]|$)/.test(next) ? next : "/app");

/** Fixed texts, so the address bar can't put words on this page. */
const GOOGLE = {
  invite: "climbOS is invite only, and that Google account’s address has no invitation. Sign in with the address you were invited with.",
  suspended: "This account is suspended. Contact climbOS support.",
  mac: "The Mac app isn’t open to this account. Sign in at climbos.app instead.",
  cancelled: "Google sign-in was cancelled.",
  failed: "Google sign-in didn’t work. Try again, or use your password.",
  off: "Google sign-in isn’t available here. Use your password.",
} as const;

export default async function Page({ searchParams }: { searchParams: Promise<{ next?: string; new?: string; google?: string }> }) {
  const p = await searchParams, t = await token(), next = safe(p.next);
  let over = !t;
  const me = t ? await cloud("auth.me", { token: t }).catch((e: unknown) => { over = e instanceof CloudError && e.code === "signed_out"; return null; }) : null;
  if (me?.stage === "full") redirect(next);
  const h = await headers(), mac = isMacApp(h), google = googleOn() && (!mac || macTakesGoogle(h));
  const problem = p.google && Object.hasOwn(GOOGLE, p.google) ? GOOGLE[p.google as keyof typeof GOOGLE] : null;
  const { signUp } = await cloud("auth.openings", {}).catch(() => ({ signUp: false }));
  return <div className={`contents ${reckless.variable}`}><SignIn signUp={signUp && !mac} mac={mac} next={next} isNew={p.new !== undefined} google={google} problem={problem} over={over} start={me ? { stage: me.stage as "setup" | "second", email: me.email, needsName: me.needsName! } : null} /></div>;
}
