// Loaded into the web server by web-check.mjs: calls to the check's backend go to its local port, and nothing else leaves this computer.
import dns from "node:dns";

const real = globalThis.fetch, backend = process.env.CHECK_BACKEND, HOSTS = /^https:\/\/some-deployment\.convex\.(?:site|cloud)(?=\/|$)/;
const ICON = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const inside = (host) => ["localhost", "127.0.0.1", "::1"].includes(host);
const refuse = (what) => { console.error(`OUTSIDE ${what}`); return new TypeError(`The check refused ${what}`); };
globalThis.fetch = async (to, init) => {
  const url = String(to instanceof Request ? to.url : to);
  if (HOSTS.test(url)) return await real(url.replace(HOSTS, backend), init ?? (to instanceof Request ? to : undefined));
  // A website's own icon comes from Google. A small picture stands in for it.
  if (url.startsWith("https://www.google.com/s2/favicons")) return new Response(ICON, { headers: { "content-type": "image/png" } });
  if (/^https?:/.test(url) && !inside(new URL(url).hostname)) throw refuse(new URL(url).host);
  return await real(to, init);
};
const lookup = dns.lookup;
dns.lookup = (host, ...rest) => (inside(host) ? lookup(host, ...rest) : rest.at(-1)(refuse(host)));
