// DMARC aggregate reports (RFC 7489 appendix C): the XML mail providers send
// to the rua= address. A small, strict reader in TypeScript instead of
// running parsedmarc as a service: the aggregate schema is flat and stable,
// the reports are small, and this keeps one less private app to run. The
// worker unpacks the attachment (gzip or zip) and hands the XML here.

export type DmarcRecord = { sourceIp: string; count: number; disposition: string; dkim: "pass" | "fail"; spf: "pass" | "fail"; headerFrom: string };
export type DmarcReport = {
  orgName: string;
  reportId: string;
  domain: string;
  policy: string | null;
  begin: Date;
  end: Date;
  records: DmarcRecord[];
};

const decode = (s: string) =>
  s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&").trim();

function blocks(xml: string, tag: string): string[] {
  const out: string[] = [];
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "gi");
  for (const m of xml.matchAll(re)) out.push(m[1]!);
  return out;
}

const first = (xml: string, tag: string) => {
  const b = blocks(xml, tag)[0];
  return b === undefined ? null : decode(b);
};

/** Reads one aggregate report, or null when it isn't one. Never runs entities or DTDs. */
export function parseDmarcReport(xml: string): DmarcReport | null {
  if (xml.length > 20_000_000 || /<!DOCTYPE|<!ENTITY/i.test(xml)) return null;
  const meta = blocks(xml, "report_metadata")[0];
  const pol = blocks(xml, "policy_published")[0];
  if (!meta || !pol) return null;
  const range = blocks(meta, "date_range")[0] ?? "";
  const begin = Number(first(range, "begin"));
  const end = Number(first(range, "end"));
  const domain = first(pol, "domain")?.toLowerCase();
  if (!domain || !Number.isFinite(begin) || !Number.isFinite(end)) return null;
  const records: DmarcRecord[] = blocks(xml, "record")
    .slice(0, 10_000)
    .map((r) => {
      const row = blocks(r, "row")[0] ?? "";
      const evaluated = blocks(row, "policy_evaluated")[0] ?? "";
      return {
        sourceIp: first(row, "source_ip") ?? "",
        count: Math.max(0, Number(first(row, "count")) || 0),
        disposition: (first(evaluated, "disposition") ?? "none").toLowerCase(),
        dkim: (first(evaluated, "dkim") ?? "fail").toLowerCase() === "pass" ? "pass" : "fail",
        spf: (first(evaluated, "spf") ?? "fail").toLowerCase() === "pass" ? "pass" : "fail",
        headerFrom: (first(blocks(r, "identifiers")[0] ?? "", "header_from") ?? domain).toLowerCase(),
      } satisfies DmarcRecord;
    })
    .filter((r) => r.sourceIp);
  return {
    orgName: (first(meta, "org_name") ?? "unknown").slice(0, 200),
    reportId: (first(meta, "report_id") ?? "").slice(0, 200),
    domain,
    policy: first(pol, "p"),
    begin: new Date(begin * 1000),
    end: new Date(end * 1000),
    records,
  };
}

export type DmarcSummary = { messages: number; aligned: number; failed: number; quarantined: number; rejected: number; sources: number };

/** Totals for the Deliverability page: how much mail passed, and how much was quarantined or rejected. */
export function summariseDmarc(reports: readonly DmarcReport[]): DmarcSummary {
  const s: DmarcSummary = { messages: 0, aligned: 0, failed: 0, quarantined: 0, rejected: 0, sources: 0 };
  const ips = new Set<string>();
  for (const r of reports)
    for (const x of r.records) {
      s.messages += x.count;
      if (x.dkim === "pass" || x.spf === "pass") s.aligned += x.count;
      else s.failed += x.count;
      if (x.disposition === "quarantine") s.quarantined += x.count;
      if (x.disposition === "reject") s.rejected += x.count;
      ips.add(x.sourceIp);
    }
  s.sources = ips.size;
  return s;
}
