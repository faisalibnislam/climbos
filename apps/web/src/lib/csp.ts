// What the app's own pages may load. Files upload straight from the browser to the backend's storage, so that one address is allowed too.

/** Where the backend takes uploads, from the address the web server calls it at. Convex answers calls on .convex.site and takes files on .convex.cloud. */
export function uploadOrigin(cloud: string | undefined): string | null {
  try {
    const url = new URL(cloud ?? "");
    return url.protocol === "https:" ? url.origin.replace(/\.convex\.site$/, ".convex.cloud") : null;
  } catch { return null; }
}
/** Cloudflare's check that a person asks, on the pages that send a code or a request. */
const CHECK = "https://challenges.cloudflare.com";
/** The store of visitors' pictures. Pages show them from climbOS's own address (app/faces) and only fall back to this one. */
const FACES = "https://avatars.climbos.app";
/** The content security policy. `blob:` media is a video a person just added, opened only to read its length. */
/** Pages made anew for each request. Only these can carry a mark; the public ones are made once for everyone. */
export const madeAnew = (path: string) => /^\/(app|sign-in|connect|link)(\/|$)/.test(path);
/** `mark` is a new one for each request: then only scripts that carry it run, and what they load themselves. Pictures come from climbOS and the store of faces alone. */
export function policy(dev: boolean, cloud: string | undefined, mark?: string): string {
  const local = dev ? " http://127.0.0.1:*" : "", upload = uploadOrigin(cloud);
  return [
    "default-src 'self'", `script-src 'self' ${mark ? `'nonce-${mark}' 'strict-dynamic'` : "'unsafe-inline'"} ${CHECK}${dev ? " 'unsafe-eval'" : ""}`, "style-src 'self' 'unsafe-inline'", `img-src 'self' data: blob: ${mark ? `${FACES}${upload ? ` ${upload}` : ""}` : "https:"}${local}`, "media-src 'self' blob:",
    // A team's own font, for the preview of its emails and reports. The preview stands in the page itself and goes by the page's rules.
    `font-src 'self'${mark ? ` data:${upload ? ` ${upload}` : ""}${local}` : ""}`,
    `connect-src 'self'${upload ? ` ${upload}` : ""}${dev ? ` ws:${local}` : ""}`, `frame-src ${CHECK}`, "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
  ].join("; ");
}
