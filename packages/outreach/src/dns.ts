// Sending-domain checks in plain words: Sender check (SPF), Signature check
// (DKIM), Domain policy (DMARC), Mail server (MX) and the tracking domain.
// The worker resolves records with Node's dns module; this file only judges them.

export type Resolver = {
  txt(name: string): Promise<string[]>;
  mx(name: string): Promise<{ exchange: string; priority: number }[]>;
  cname(name: string): Promise<string[]>;
};

export type CheckStatus = "pass" | "warn" | "fail";
export type DomainCheck = { key: "spf" | "dkim" | "dmarc" | "mx" | "tracking"; name: string; status: CheckStatus; detail: string; fix: string | null; record?: string | null };

/** DKIM selectors Google Workspace and Microsoft 365 publish by default. */
export const DKIM_SELECTORS: Record<"gmail" | "outlook", string[]> = { gmail: ["google"], outlook: ["selector1", "selector2"] };
const SPF_INCLUDE: Record<"gmail" | "outlook", string> = { gmail: "_spf.google.com", outlook: "spf.protection.outlook.com" };
const PROVIDER_NAME = { gmail: "Google Workspace", outlook: "Microsoft 365" } as const;

const NOT_FOUND = new Set(["ENODATA", "ENOTFOUND", "ENONAME", "NXDOMAIN", "ESERVFAIL_NODATA"]);

async function safe<T>(f: () => Promise<T[]>): Promise<T[] | "error"> {
  try {
    return await f();
  } catch (e) {
    return NOT_FOUND.has((e as { code?: string }).code ?? "") ? [] : "error";
  }
}

const joinTxt = (r: string[] | string[][]) => (r as (string | string[])[]).map((x) => (Array.isArray(x) ? x.join("") : x));

export type DomainCheckInput = {
  domain: string;
  /** Which providers the workspace sends from on this domain. */
  providers: ("gmail" | "outlook")[];
  /** The workspace's own tracking subdomain (e.g. track.example.com) and where it must point. */
  tracking?: { host: string; target: string } | null;
};

/** Runs every check for one sending domain. Never throws: a lookup that fails becomes a warning. */
export async function checkDomain(r: Resolver, input: DomainCheckInput): Promise<DomainCheck[]> {
  const d = input.domain.toLowerCase();
  const providers = input.providers.length ? input.providers : (["gmail"] as const);
  const out: DomainCheck[] = [];
  const host = (p: (typeof providers)[number]) => PROVIDER_NAME[p];

  // Mail server (MX)
  const mx = await safe(() => r.mx(d));
  if (mx === "error") out.push({ key: "mx", name: "Mail server (MX)", status: "warn", detail: "We couldn't look this up just now.", fix: "We'll try again later." });
  else if (!mx.length) out.push({ key: "mx", name: "Mail server (MX)", status: "fail", detail: "Missing. Replies to this domain have nowhere to go.", fix: "Ask whoever manages your domain to add the mail server records your email provider gives you." });
  else out.push({ key: "mx", name: "Mail server (MX)", status: "pass", detail: "Passing. Replies can reach you.", fix: null, record: mx.map((m) => m.exchange).join(", ") });

  // Sender check (SPF)
  const txt = await safe(async () => joinTxt(await r.txt(d)));
  if (txt === "error") out.push({ key: "spf", name: "Sender check (SPF)", status: "warn", detail: "We couldn't look this up just now.", fix: "We'll try again later." });
  else {
    const spf = txt.filter((t) => /^v=spf1\b/i.test(t.trim()));
    const missing = providers.filter((p) => !spf.some((s) => s.toLowerCase().includes(`include:${SPF_INCLUDE[p]}`)));
    if (!spf.length) out.push({ key: "spf", name: "Sender check (SPF)", status: "fail", detail: "Missing. Mail servers can't tell your emails are really from you.", fix: `Ask whoever manages your domain to add one SPF record that includes ${providers.map((p) => SPF_INCLUDE[p]).join(" and ")}. We'll show you the exact line to send them.`, record: null });
    else if (spf.length > 1) out.push({ key: "spf", name: "Sender check (SPF)", status: "fail", detail: "There are two SPF records, so both are ignored.", fix: "Ask whoever manages your domain to merge them into one.", record: spf.join(" | ") });
    else if (missing.length) out.push({ key: "spf", name: "Sender check (SPF)", status: "fail", detail: `Doesn't list ${missing.map(host).join(" or ")}, which sends your email.`, fix: `Ask whoever manages your domain to add include:${missing.map((p) => SPF_INCLUDE[p]).join(" include:")} to the SPF record.`, record: spf[0] });
    else if (/\+all\b/i.test(spf[0]!)) out.push({ key: "spf", name: "Sender check (SPF)", status: "warn", detail: "Lets anyone send as you (+all).", fix: "Ask whoever manages your domain to end the record with ~all instead.", record: spf[0] });
    else out.push({ key: "spf", name: "Sender check (SPF)", status: "pass", detail: "Passing.", fix: null, record: spf[0] });
  }

  // Signature check (DKIM)
  const found: string[] = [];
  let dkimError = false;
  for (const p of providers) {
    for (const sel of DKIM_SELECTORS[p]) {
      const name = `${sel}._domainkey.${d}`;
      const t = await safe(async () => joinTxt(await r.txt(name)));
      const c = p === "outlook" ? await safe(() => r.cname(name)) : [];
      if (t === "error" || c === "error") dkimError = true;
      else if (t.some((x) => /v=DKIM1|k=rsa|p=/i.test(x)) || c.length) found.push(p);
    }
  }
  const unsigned = providers.filter((p) => !found.includes(p));
  if (!unsigned.length) out.push({ key: "dkim", name: "Signature check (DKIM)", status: "pass", detail: "Passing.", fix: null });
  else if (dkimError) out.push({ key: "dkim", name: "Signature check (DKIM)", status: "warn", detail: "We couldn't look this up just now.", fix: "We'll try again later." });
  else out.push({ key: "dkim", name: "Signature check (DKIM)", status: "fail", detail: `Missing for ${unsigned.map(host).join(" and ")}. Your emails aren't signed, so more land in spam.`, fix: `Turn on email signing in ${unsigned.map(host).join(" and ")} (an admin setting), then ask whoever manages your domain to add the record it shows.` });

  // Domain policy (DMARC)
  const dm = await safe(async () => joinTxt(await r.txt(`_dmarc.${d}`)));
  if (dm === "error") out.push({ key: "dmarc", name: "Domain policy (DMARC)", status: "warn", detail: "We couldn't look this up just now.", fix: "We'll try again later." });
  else {
    const rec = dm.find((x) => /^v=DMARC1\b/i.test(x.trim()));
    const policy = rec ? (/\bp=(none|quarantine|reject)\b/i.exec(rec)?.[1]?.toLowerCase() ?? null) : null;
    if (!rec) out.push({ key: "dmarc", name: "Domain policy (DMARC)", status: "fail", detail: "Missing. Gmail and Yahoo expect it from anyone sending a lot of email.", fix: "Ask whoever manages your domain to add it, and we'll show you what to send them." });
    else if (!policy) out.push({ key: "dmarc", name: "Domain policy (DMARC)", status: "fail", detail: "Present but broken (no policy).", fix: "Ask whoever manages your domain to fix it; we'll show you the right line.", record: rec });
    else out.push({ key: "dmarc", name: "Domain policy (DMARC)", status: "pass", detail: policy === "none" ? "Passing (monitoring only)." : `Passing (${policy}).`, fix: null, record: rec });
  }

  // Tracking domain (CNAME)
  if (input.tracking) {
    const c = await safe(() => r.cname(input.tracking!.host));
    const target = input.tracking.target.toLowerCase().replace(/\.$/, "");
    if (c === "error") out.push({ key: "tracking", name: "Tracking domain", status: "warn", detail: "We couldn't look this up just now.", fix: "We'll try again later." });
    else if (c.some((x) => x.toLowerCase().replace(/\.$/, "") === target)) out.push({ key: "tracking", name: "Tracking domain", status: "pass", detail: `Passing. Links use ${input.tracking.host}.`, fix: null });
    else out.push({ key: "tracking", name: "Tracking domain", status: "fail", detail: `${input.tracking.host} doesn't point to climbOS yet.`, fix: "Ask whoever manages your domain to add the record we show you. Until then, links aren't tracked." });
  }
  return out;
}

/** The DNS lines for whoever manages the domain (shown only on request, never as the page's main text). */
export function suggestedRecords(domain: string, providers: ("gmail" | "outlook")[], rua?: string | null): { name: string; type: "TXT"; value: string }[] {
  const includes = (providers.length ? providers : ["gmail"]).map((p) => `include:${SPF_INCLUDE[p as "gmail" | "outlook"]}`).join(" ");
  return [
    { name: domain, type: "TXT", value: `v=spf1 ${includes} ~all` },
    { name: `_dmarc.${domain}`, type: "TXT", value: `v=DMARC1; p=none;${rua ? ` rua=mailto:${rua};` : ""} adkim=r; aspf=r` },
  ];
}
