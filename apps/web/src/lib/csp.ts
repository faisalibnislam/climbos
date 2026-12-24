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
/** The content security policy. `blob:` media is a video a person just added, opened only to read its length. */
export function policy(dev: boolean, cloud: string | undefined): string {
  const local = dev ? " http://127.0.0.1:*" : "", upload = uploadOrigin(cloud);
  return [
    "default-src 'self'", `script-src 'self' 'unsafe-inline' ${CHECK}${dev ? " 'unsafe-eval'" : ""}`, "style-src 'self' 'unsafe-inline'", `img-src 'self' data: blob: https:${local}`, "media-src 'self' blob:", "font-src 'self'",
    `connect-src 'self'${upload ? ` ${upload}` : ""}${dev ? ` ws:${local}` : ""}`, `frame-src ${CHECK}`, "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
  ].join("; ");
}
