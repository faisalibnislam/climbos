// The company page's Infrastructure tab: the TLS certificate (issuer, expiry,
// names), server, CDN, the redirect chain, HTTP to HTTPS, HSTS, and
// subdomains from certificate logs, DNS and the Wayback Machine. Read from
// public.company_infra, written by the weekly watch and Check now.

import { DetailsList, Pill, Section } from "@/components/ui";
import { formatDate } from "@/lib/format";
import { NOT_AVAILABLE } from "@/lib/intel";
import { must } from "@/lib/must";
import { createClient } from "@/lib/supabase/server";
import { InfraCheckButton } from "./infra-check";
import type { TabProps } from "./company-shared";

type Tls = { issuer: string | null; subject: string | null; valid_from: string | null; valid_to: string | null; sans: string[]; authorized: boolean; error: string | null; protocol: string | null };
type InfraRow = {
  checked_at: string;
  url: string | null;
  https: boolean | null;
  http_redirects: boolean | null;
  hsts: { max_age: number; include_subdomains: boolean; preload: boolean } | null;
  server: string | null;
  cdn: string | null;
  previous_cdn: string | null;
  cdn_changed_at: string | null;
  redirects: { url: string; status: number }[];
  tls: Tls | null;
  subdomains: { name: string; sources: string[] }[];
  error: string | null;
};

const SOURCE: Record<string, string> = { crtsh: "Certificate logs", dns: "DNS records", wayback: "Wayback Machine", certificate: "Their certificate" };
const TLS_ERROR: Record<string, string> = {
  CERT_HAS_EXPIRED: "the certificate has expired",
  ERR_TLS_CERT_ALTNAME_INVALID: "the certificate is for another name",
  DEPTH_ZERO_SELF_SIGNED_CERT: "the certificate is self-signed",
  SELF_SIGNED_CERT_IN_CHAIN: "a self-signed certificate is in the chain",
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: "the certificate chain is incomplete",
};

/** Days from now until a date (negative once it has passed). */
const daysLeft = (iso: string) => Math.floor((Date.parse(iso) - Date.now()) / 86_400_000);
const yesNo = (v: boolean | null, yes: string, no: string) => (v === null ? <span className="text-fg-2">Not checked</span> : v ? yes : no);

function hstsText(h: InfraRow["hsts"]): string {
  if (!h) return "Not sent";
  const age = h.max_age >= 86_400 ? `${Math.round(h.max_age / 86_400).toLocaleString("en-GB")} days` : `${h.max_age.toLocaleString("en-GB")} seconds`;
  return [age, h.include_subdomains ? "includes subdomains" : null, h.preload ? "preload" : null].filter(Boolean).join(", ");
}

export async function InfrastructureTab({ slug, workspaceId, c, canEdit }: TabProps) {
  const supabase = await createClient();
  const res = await supabase
    .from("company_infra")
    .select("checked_at, url, https, http_redirects, hsts, server, cdn, previous_cdn, cdn_changed_at, redirects, tls, subdomains, error")
    .eq("company_id", c.id)
    .eq("workspace_id", workspaceId)
    .maybeSingle();
  const row = must(res, "the company's infrastructure") as InfraRow | null;
  const check = canEdit && c.website ? <InfraCheckButton slug={slug} companyId={c.id} label={row ? "Check again" : "Check now"} /> : null;
  if (!row) {
    return (
      <Section title="Infrastructure" description={c.website ? "Checked on the weekly watch, or now." : "Add their website to check it."} actions={check} card>
        <p className="text-meta text-fg-2">Infrastructure: {NOT_AVAILABLE}</p>
      </Section>
    );
  }
  const tls = row.tls;
  // Counted from when the page is read, not from the check.
  const left = tls?.valid_to ? daysLeft(tls.valid_to) : null;
  return (
    <div className="grid gap-section lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <div className="flex flex-col gap-section">
        <Section title="Security" description={`Checked ${formatDate(row.checked_at)}.`} actions={check} card>
          <DetailsList
            items={[
              { label: "HTTPS", value: yesNo(row.https, "Yes, with a valid certificate", tls ? `No: ${TLS_ERROR[tls.error ?? ""] ?? tls.error ?? "the certificate doesn't verify"}` : "No answer on port 443") },
              { label: "HTTP to HTTPS", value: yesNo(row.http_redirects, "Redirects to HTTPS", "Doesn't redirect") },
              { label: "HSTS", value: hstsText(row.hsts) },
            ]}
          />
        </Section>
        <Section title="Certificate" description={tls?.protocol ? `Read over ${tls.protocol}.` : "The TLS certificate their site serves."} card>
          {tls ? (
            <div className="flex flex-col gap-3">
              <DetailsList
                items={[
                  { label: "Issuer", value: tls.issuer ?? "Not named" },
                  { label: "Issued to", value: tls.subject ?? "Not named" },
                  { label: "Valid from", value: tls.valid_from ? formatDate(tls.valid_from) : "Not given" },
                  {
                    label: "Expires",
                    value: tls.valid_to ? (
                      <span className="inline-flex items-center gap-1.5">
                        <span className="tnum">{formatDate(tls.valid_to)}</span>
                        {left !== null && left < 0 ? <Pill tone="bad">Expired</Pill> : left !== null && left <= 21 ? <Pill tone="warn">{`In ${left} day${left === 1 ? "" : "s"}`}</Pill> : null}
                      </span>
                    ) : (
                      "Not given"
                    ),
                  },
                ]}
              />
              {tls.sans.length ? (
                <div className="flex flex-col gap-1">
                  <span className="text-meta text-fg-2">Names on the certificate</span>
                  <p className="text-ui break-words">
                    {tls.sans.slice(0, 20).join(", ")}
                    {tls.sans.length > 20 ? `, and ${tls.sans.length - 20} more` : ""}
                  </p>
                </div>
              ) : null}
            </div>
          ) : (
            <p className="text-meta text-fg-2">Nothing answered with TLS on port 443.</p>
          )}
        </Section>
        <Section title="Server and CDN" card>
          <DetailsList
            items={[
              { label: "Server", value: row.server ?? "Not named" },
              { label: "CDN", value: row.cdn ?? "None recognised" },
              ...(row.previous_cdn ? [{ label: "Before", value: `${row.previous_cdn}${row.cdn_changed_at ? `, until ${formatDate(row.cdn_changed_at)}` : ""}` }] : []),
            ]}
          />
        </Section>
      </div>
      <div className="flex flex-col gap-section">
        <Section title="Redirects" description="From the address on file to their home page." card>
          {row.redirects.length ? (
            <ol className="flex flex-col divide-y divide-border">
              {row.redirects.map((h, i) => (
                <li key={`${h.url}-${i}`} className="flex items-baseline justify-between gap-3 py-1.5">
                  <span className="min-w-0 truncate text-ui">{h.url}</span>
                  <span className="tnum shrink-0 text-meta text-fg-2">{h.status}</span>
                </li>
              ))}
            </ol>
          ) : (
            <p className="text-meta text-fg-2">{row.error ?? "No redirects."}</p>
          )}
        </Section>
        <Section title="Subdomains" description="From certificate logs, DNS records, the Wayback Machine and their certificate." card>
          {row.subdomains.length ? (
            <ul className="flex flex-col divide-y divide-border">
              {row.subdomains.map((s) => (
                <li key={s.name} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 py-1.5">
                  <span className="min-w-0 truncate text-ui">{s.name}</span>
                  <span className="text-meta text-fg-2">{s.sources.map((x) => SOURCE[x] ?? x).join(", ")}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-meta text-fg-2">Subdomains: {NOT_AVAILABLE}</p>
          )}
        </Section>
      </div>
    </div>
  );
}
