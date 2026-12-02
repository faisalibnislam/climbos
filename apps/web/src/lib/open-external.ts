// Opening a real web page from climbOS: a company's website, a LinkedIn or other social profile, a source or evidence
// link. In the Mac app the page opens in the Mac's default browser through the shell's opener (the engine's
// POST /__climbos/open-url), never inside the climbOS window; on the web it opens in a new tab. Web addresses only:
// anything that isn't http or https is refused, and a bare domain ("bombardier.com") becomes https://.

/** The web address to open for `input` (a URL or a bare domain), or null when it isn't a web address. */
export function webUrl(input: string | null | undefined): string | null {
  const raw = typeof input === "string" ? input.trim() : "";
  if (!raw || raw.length > 4096 || /\s/.test(raw)) return null;
  // A scheme other than http(s) (mailto:, javascript:, file:, tel:…) is never opened.
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(raw)?.[1]?.toLowerCase();
  if (scheme && scheme !== "http" && scheme !== "https" && !/^[^/]+:\d+(\/|$)/.test(raw)) return null;
  const withScheme = scheme === "http" || scheme === "https" ? raw : `https://${raw.replace(/^\/+/, "")}`;
  try {
    const url = new URL(withScheme);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    // A host that looks like a domain (a dot) or localhost; "acme" alone isn't an address.
    if (!url.hostname.includes(".") && url.hostname !== "localhost") return null;
    return url.href;
  } catch {
    return null;
  }
}

/** How a web address reads in a label: the host without "www.", for "Open bombardier.com in your browser". */
export function webHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

const inMacApp = () => process.env.NEXT_PUBLIC_CLIMBOS_DESKTOP === "1";

/** Opens a web page in the person's browser. False when it couldn't (not a web address, or the shell refused). */
export async function openInBrowser(input: string): Promise<boolean> {
  const url = webUrl(input);
  if (!url) return false;
  if (!inMacApp()) {
    window.open(url, "_blank", "noopener,noreferrer");
    return true;
  }
  try {
    const r = await fetch("/__climbos/open-url", {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url }),
    });
    return r.ok;
  } catch {
    return false;
  }
}
