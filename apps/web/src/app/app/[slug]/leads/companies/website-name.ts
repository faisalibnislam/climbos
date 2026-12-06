"use client";

// Add a company from its website (docs/gaps-2026-12.md G17): on the Mac, a pasted website is read for the company's
// name (climbos_directory_company_name: the site's own pages, never a paid lookup). The web app has no reader, so
// there it does nothing and the person types the name.

import { useMemo, useRef, useState } from "react";
import { createDirectoryClient } from "@/lib/directory-search";
import { createClient } from "@/lib/supabase/client";
import { CLIMBOS_LOCAL } from "@/lib/supabase/env";

/** acme.com from "https://www.acme.com/about", "acme.com" or "www.acme.com"; null for anything that isn't a website. */
export function websiteDomain(typed: string): string | null {
  const t = typed.trim();
  if (!t || /\s/.test(t) || t.includes("@")) return null;
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `https://${t}`);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    const host = u.hostname.toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
    return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) && !/^\d+(\.\d+)+$/.test(host) ? host : null;
  } catch {
    return null;
  }
}

export type WebsiteNameStatus = { busy: boolean; domain: string; text: string } | null;

/** The name a reading came to, in words for the dialog. */
export function readingText(r: { outcome: string; name: string | null; message: string }): string {
  if (r.name && (r.outcome === "found" || r.outcome === "fresh" || r.outcome === "has_name")) return `From their website: ${r.name}`;
  if (r.name && r.outcome === "guess") return `Guessed from the web address: ${r.name}. Check it.`;
  if (r.outcome === "mail_host") return "That's an email provider, not a company.";
  return r.message;
}

export function useWebsiteName(wsId: string | undefined) {
  const on = CLIMBOS_LOCAL && !!wsId;
  const client = useMemo(() => (on ? createDirectoryClient(createClient()) : null), [on]);
  const [status, setStatus] = useState<WebsiteNameStatus>(null);
  const last = useRef<string | null>(null);
  return {
    on,
    status,
    reset: () => {
      last.current = null;
      setStatus(null);
    },
    /** Reads the website once per domain; the name it found, or null. */
    run: async (typed: string): Promise<string | null> => {
      const domain = websiteDomain(typed);
      if (!on || !client?.findCompanyName || !wsId || !domain || domain === last.current) return null;
      last.current = domain;
      setStatus({ busy: true, domain, text: `Reading ${domain}` });
      try {
        const r = await client.findCompanyName(wsId, domain, true);
        if (last.current !== domain) return null;
        setStatus({ busy: false, domain, text: readingText(r) });
        return r.outcome === "mail_host" ? null : r.name;
      } catch (e) {
        if (last.current === domain) setStatus({ busy: false, domain, text: e instanceof Error ? e.message : "We couldn't read that website." });
        return null;
      }
    },
  };
}
