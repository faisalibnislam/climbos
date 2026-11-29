// The push services browsers actually hand out subscriptions for. climbOS only
// sends pushes (server-side POSTs) to these hosts, so a made-up "subscription"
// can't point the server at an address of someone's choosing.
//   Chrome, Edge (Chromium), Opera, Samsung: fcm.googleapis.com
//   Firefox: *.push.services.mozilla.com
//   Legacy Edge / Windows: *.notify.windows.com (WNS)
//   Safari (macOS, iOS): web.push.apple.com
const EXACT = new Set(["fcm.googleapis.com", "web.push.apple.com"]);
const SUFFIXES = [".push.services.mozilla.com", ".notify.windows.com"];

export function isPushServiceEndpoint(endpoint: string): boolean {
  if (endpoint.length > 2048) return false;
  let u: URL;
  try {
    u = new URL(endpoint);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" || u.username || u.password || (u.port && u.port !== "443")) return false;
  const host = u.hostname.toLowerCase();
  return EXACT.has(host) || SUFFIXES.some((s) => host.endsWith(s));
}
