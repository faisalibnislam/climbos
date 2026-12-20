import "server-only";
import { cookies } from "next/headers";

const secure = process.env.NODE_ENV === "production";
/** The __Host- prefix keeps other subdomains from setting it. Browsers allow that only over https. */
const NAME = secure ? "__Host-climbos" : "climbos";

export const token = async () => (await cookies()).get(NAME)?.value ?? null;
/** The Mac app shows this web app and says so in its user agent. The backend lets only climbOS staff sign in there. */
export const isMacApp = (h: Headers) => /climbOS-Mac\//.test(h.get("user-agent") ?? "");
/** From 1.6.1 the Mac app opens Google in a system sign-in window; older ones can't sign in with Google. */
export const macTakesGoogle = (h: Headers) => {
  const v = /climbOS-Mac\/(\d+)\.(\d+)\.(\d+)/.exec(h.get("user-agent") ?? "")?.slice(1).map(Number);
  return !!v && (v[0]! * 1e6 + v[1]! * 1e3 + v[2]!) >= 1_006_001;
};
export async function keep(value: string, days = 30) {
  (await cookies()).set(NAME, value, { httpOnly: true, secure, sameSite: "lax", path: "/", maxAge: days * 86400 });
}
export const forget = async () => (await cookies()).set(NAME, "", { httpOnly: true, secure, sameSite: "lax", path: "/", maxAge: 0 });

/** The visitor's address, for limits on tries. Vercel sets this header itself and drops any sent from outside. */
export const ipOf = (h: Headers) => (h.get("x-forwarded-for") ?? "").split(",")[0]!.trim() || "unknown";
/** Other websites can't make a signed-in browser change anything here. */
export function sameOrigin(request: Request) {
  const origin = request.headers.get("origin");
  return origin !== null && URL.canParse(origin) && new URL(origin).host === request.headers.get("host");
}
/** "Chrome on Mac", for the list of signed-in devices. */
export function deviceName(agent: string) {
  if (/climbOS-Mac\//.test(agent)) return "climbOS on Mac";
  const browser = /Edg\//.test(agent) ? "Edge" : /OPR\//.test(agent) ? "Opera" : /Firefox\//.test(agent) ? "Firefox" : /Chrome\//.test(agent) ? "Chrome" : /Safari\//.test(agent) ? "Safari" : "A browser";
  const system = /iPhone/.test(agent) ? "iPhone" : /iPad/.test(agent) ? "iPad" : /Android/.test(agent) ? "Android" : /Mac OS X/.test(agent) ? "Mac" : /Windows/.test(agent) ? "Windows" : /Linux/.test(agent) ? "Linux" : "";
  return system ? `${browser} on ${system}` : browser;
}
