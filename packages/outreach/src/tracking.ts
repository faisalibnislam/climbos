// Open and click tracking (off by default). Tokens are signed so a link can't
// be forged into an open redirect: the click endpoint only redirects to a URL
// that was in the email when it was sent.

import { createHash, createHmac, timingSafeEqual } from "@climbos/platform/crypto";

export type TrackKind = "o" | "c";

const sign = (secret: string, payload: string) => createHmac("sha256", `${secret}:outreach-tracking`).update(payload).digest("base64url").slice(0, 22);

/** A token for one email (and, for clicks, one link). */
export function trackingToken(secret: string, messageId: string, kind: TrackKind, url?: string): string {
  const body = Buffer.from(JSON.stringify(kind === "c" ? [messageId, kind, url ?? ""] : [messageId, kind]), "utf8").toString("base64url");
  return `${body}.${sign(secret, body)}`;
}

/** The email and link a token stands for, or null when it was changed or made up. */
export function readTrackingToken(secret: string, token: string): { messageId: string; kind: TrackKind; url: string | null } | null {
  const [body, mac] = token.split(".");
  if (!body || !mac || body.length > 3000) return null;
  const want = sign(secret, body);
  if (want.length !== mac.length || !timingSafeEqual(Buffer.from(want), Buffer.from(mac))) return null;
  try {
    const v = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as unknown[];
    if (typeof v[0] !== "string" || (v[1] !== "o" && v[1] !== "c")) return null;
    const url = typeof v[2] === "string" && /^https?:\/\//i.test(v[2]) ? v[2] : null;
    if (v[1] === "c" && !url) return null;
    return { messageId: v[0], kind: v[1], url };
  } catch {
    return null;
  }
}

/**
 * The climbOS click id for one email: added as climbos_cid to links that go to
 * the team's own websites, so the site script (after the visitor consents)
 * can tie the visit to the recipient (docs/site-intent.md). Derived from the
 * email's Message-ID, so nothing new is stored; public.site_click_id() gives
 * the same value.
 */
export function siteClickId(messageId: string): string {
  return createHash("md5").update(`climbos-cid:${messageId}`).digest("hex").slice(0, 24);
}

/** The link with climbos_cid added when it goes to one of `domains` (or a subdomain); else unchanged. */
export function tagSiteLink(url: string, domains: readonly string[], clickId: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return url;
  }
  const host = u.hostname.toLowerCase();
  if (!domains.some((d) => host === d || host.endsWith(`.${d}`))) return url;
  u.searchParams.set("climbos_cid", clickId);
  return u.toString();
}

const LINK = /\bhttps?:\/\/[^\s<>"')\]]+/gi;

/**
 * Rewrites the links in a body through the tracking host (the workspace's own
 * tracking domain when it is set up and checked, else climbOS's). The
 * unsubscribe link is never rewritten.
 */
export function rewriteLinks(body: string, opts: { secret: string; messageId: string; base: string; keep: (url: string) => boolean; siteDomains?: readonly string[] }): string {
  const base = opts.base.replace(/\/+$/, "");
  // Links to the team's own websites carry the click id (only tracked links do).
  const tag = (url: string) => (opts.siteDomains?.length ? tagSiteLink(url, opts.siteDomains, siteClickId(opts.messageId)) : url);
  return body.replace(LINK, (url) => (opts.keep(url) ? url : `${base}/t/c/${trackingToken(opts.secret, opts.messageId, "c", tag(url))}`));
}

/** The 1x1 open pixel for an HTML email. */
export function openPixel(opts: { secret: string; messageId: string; base: string }): string {
  return `<img src="${opts.base.replace(/\/+$/, "")}/t/o/${trackingToken(opts.secret, opts.messageId, "o")}" width="1" height="1" alt="" style="display:none">`;
}

/** Plain text as simple HTML (for when open tracking needs an HTML part). */
export function textToHtml(text: string): string {
  const esc = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return `<div>${esc
    .split(/\n{2,}/)
    .map((p) => `<p>${p.replace(/\n/g, "<br>").replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>')}</p>`)
    .join("")}</div>`;
}
