// Free checks on how the sender proves who they are: SPF, DKIM, DMARC and MX. Public DNS records only; nothing is sent to a mail server.
import type { Check, CheckResult } from "@climbos/engine";
import { registrable } from "./checks.ts";
import type { Email } from "./parse.ts";

/** Resolves [] when the name has no such record, rejects when the lookup itself failed (timeout, SERVFAIL). */
export type Dns = { txt(name: string): Promise<string[]>; mx(name: string): Promise<{ exchange: string; priority: number }[]>; /** A name's addresses. Without it, SPF's a: and exists: names aren't looked up. */ a?(name: string): Promise<string[]> };

const BUDGET_MS = 15_000;
const SPF_LIMIT = 10;
const SPF_VOID_LIMIT = 2;
const FALLBACK_SELECTORS = ["google", "selector1", "selector2", "k1", "s1", "default", "mail", "dkim"];
const NO_ANSWER = "The DNS lookup didn’t answer. Try the test again later.";
const PARTLY = "The SPF record couldn’t be fully checked: a DNS lookup for part of it didn’t answer. Try the test again later.";

// Lower-case, IDN as punycode, no trailing dot.
const clean = (d: string) => {
  const t = d.trim().toLowerCase().replace(/\.$/, "");
  if (!t) return "";
  try { return new URL("http://" + t).hostname; } catch { return ""; }
};
/** The part of a domain someone owns: the last two labels, or three under co.uk and the like. */
export const orgDomain = (domain: string): string => registrable(clean(domain));

const cut = (s: string) => s.slice(0, 200);
const tags = (rec: string) => new Map(rec.split(";").map((p) => p.trim()).filter(Boolean).map((p) => { const i = p.indexOf("="); return i < 0 ? [p.toLowerCase(), ""] as const : [p.slice(0, i).trim().toLowerCase(), p.slice(i + 1).replace(/\s+/g, "")] as const; }));

export async function authChecks(email: Email, o: { dns: Dns; type: "newsletter" | "coldEmail" | "pressRelease" | "sequence" | "productEmail" }): Promise<Check[]> {
  const from = clean(email.fromAddress.slice(email.fromAddress.lastIndexOf("@") + 1)), sender = from;
  const authLines = email.source === "eml" ? email.authResults.slice(0, 3).map(cut) : [];

  // One clock for every lookup; each name is asked once.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error("DNS budget used up")), BUDGET_MS); });
  deadline.catch(() => {});
  const cache = new Map<string, Promise<unknown>>();
  const ask = <T,>(kind: "txt" | "mx" | "a", name: string): Promise<T> => {
    const k = kind + " " + name;
    let p = cache.get(k);
    if (!p) { p = Promise.race([kind === "txt" ? o.dns.txt(name) : kind === "mx" ? o.dns.mx(name) : o.dns.a!(name), deadline]); p.catch(() => {}); cache.set(k, p); }
    return p as Promise<T>;
  };
  const txt = (n: string) => ask<string[]>("txt", n);
  const mxOf = (n: string) => ask<{ exchange: string; priority: number }[]>("mx", n);

  const mkCheck = (id: string, title: string, weight: number, result: CheckResult, detail: string, examples: string[] = []): Check =>
    ({ id, area: "sending", title, result, detail, examples: [...examples.map(cut), ...authLines].slice(0, 5), weight });
  const unchecked = (id: string, title: string, weight: number, why = NO_ANSWER) => mkCheck(id, title, weight, "notChecked", why);

  async function spf(): Promise<Check> {
    const T = "SPF record";
    // Receivers look at the address bounces go to, which is often the sending tool's.
    const back = email.returnPath ? clean(email.returnPath.slice(email.returnPath.lastIndexOf("@") + 1)) : "", from = back || sender;
    const recs = (await txt(from)).filter((r) => /^v=spf1(\s|$)/i.test(r.trim()));
    if (recs.length === 0) return mkCheck("spf", T, 3, "fail", `${from} has no SPF record, so receivers can't tell which servers may send for it.`);
    if (recs.length > 1) return mkCheck("spf", T, 3, "fail", `${from} has ${recs.length} SPF records. There must be only one, or SPF fails.`, recs);
    // Walk include: and redirect=, counting every term that costs a DNS lookup.
    // `partly` says a lookup for an include or a redirect didn't answer, so whatever the rest says can't be a pass.
    // `empty` counts the names in it that have no record at all (RFC 7208, "void lookups"): included, redirected, or named by a, mx and exists.
    let lookups = 0, empty = 0, partly = false;
    const recordsOf = async (d: string) => {
      const found = await txt(d);
      // A name built from a macro isn't the one a receiver would ask for, so it doesn't count.
      if (found.length === 0 && !d.includes("%")) empty++;
      return found.filter((x) => /^v=spf1(\s|$)/i.test(x.trim()));
    };
    /** Asks for what a, mx and exists name. A lookup that doesn't answer isn't held against the record: only whether a name is empty is wanted here. */
    const named = async (t: string, at: string) => {
      const [, kind, name] = /^(a|mx|exists)(?::([^/]+))?(?:\/.*)?$/.exec(t) ?? [], d = name ? clean(name) : kind === "exists" ? "" : at;
      if (!kind || !d || /%/.test(name ?? "") || (kind !== "mx" && !o.dns.a)) return;
      try { if (!(await ask<unknown[]>(kind === "mx" ? "mx" : "a", d)).length) empty++; } catch { /* see above */ }
    };
    const seen = new Set<string>([from]);
    const walk = async (rec: string, top: boolean, at = from): Promise<string | null> => {
      let all: string | null = null, redirect: string | null = null;
      for (const term of rec.trim().split(/\s+/).slice(1)) {
        const t = term.toLowerCase().replace(/^[+\-~?]/, "");
        if (t === "all") { all = term[0] === "+" || /^[-~?]/.test(term[0]!) ? term[0]! : "+"; continue; }
        if (t.startsWith("redirect=")) { lookups++; redirect = t.slice(9); continue; }
        if (t.startsWith("include:")) {
          lookups++;
          const d = clean(t.slice(8));
          if (d && !seen.has(d) && lookups <= SPF_LIMIT) {
            seen.add(d);
            try { const r = await recordsOf(d); if (r.length === 1) await walk(r[0]!, false, d); } catch { partly = true; }
          }
        } else if (/^(?:a|mx|ptr)(?:[:/]|$)/.test(t) || t.startsWith("exists:")) { lookups++; if (lookups <= SPF_LIMIT) await named(t, at); }
      }
      if (all === null && redirect && top) {
        const d = clean(redirect);
        if (d && !seen.has(d) && lookups <= SPF_LIMIT) {
          seen.add(d);
          try { const r = await recordsOf(d); if (r.length === 1) all = await walk(r[0]!, true, d); } catch { partly = true; }
        }
      }
      return all;
    };
    const all = await walk(recs[0]!, true);
    if (lookups > SPF_LIMIT) return mkCheck("spf", T, 3, "fail", `The SPF record needs ${lookups} DNS lookups. The limit is 10, so receivers can reject it.`, recs);
    if (empty > SPF_VOID_LIMIT) return mkCheck("spf", T, 3, "fail", `The SPF record points to ${empty} names that have no DNS record. The limit is 2, so receivers can reject it.`, recs);
    if (partly) return mkCheck("spf", T, 3, "notChecked", PARTLY, recs);
    if (all === "-" || all === "~") return mkCheck("spf", T, 3, "pass", `SPF is set up${back && back !== sender ? ` for ${back}, where bounces go,` : ""} and ends in a rule that blocks other senders.`, recs);
    return mkCheck("spf", T, 3, "warning", all ? "The SPF record allows any sender to pass. End it with -all or ~all." : "The SPF record has no closing -all or ~all rule.", recs);
  }

  const keyOk = (recs: string[]) => recs.find((r) => (tags(r).get("p") ?? "") !== "");
  async function dkim(): Promise<Check> {
    const T = "DKIM signature";
    if (email.source === "eml") {
      const sigs = email.dkim.slice(0, 3);
      // Only a release that was sent has a signature, and it is tested before that.
      if (sigs.length === 0 && (o.type === "pressRelease" || email.unsent)) return unchecked("dkim", T, 3, "It was saved before it was sent, so it isn't signed yet.");
      if (sigs.length === 0) return mkCheck("dkim", T, 3, "fail", "The email has no DKIM signature, so receivers can't tell it wasn't changed on the way.");
      // Each signature is asked about on its own, so one lookup that doesn't answer leaves the others standing.
      const unanswered: string[] = [];
      const answers = await Promise.all(sigs.map(async (s) => {
        const d = clean(s.domain);
        if (!d) return null;
        try { const rec = keyOk(await txt(`${s.selector.toLowerCase()}._domainkey.${d}`)); return rec ? { d, rec } : null; }
        catch { unanswered.push(d); return null; }
      }));
      const found = answers.filter((a) => a !== null);
      const aligned = found.find((f) => orgDomain(f.d) === orgDomain(from));
      // The one that didn't answer matters if it could be the sender's own, or if nothing else was found.
      if (!aligned && unanswered.length && (found.length === 0 || unanswered.some((d) => orgDomain(d) === orgDomain(from)))) return unchecked("dkim", T, 3);
      if (found.length === 0) return mkCheck("dkim", T, 3, "fail", "The signature points to a key that isn't published (or is empty), so it can't be checked.");
      if (aligned) return mkCheck("dkim", T, 3, "pass", `The email is signed by ${aligned.d} and the key is published.`, [aligned.rec]);
      return mkCheck("dkim", T, 3, "warning", `The key is published, but the signature is from ${found[0]!.d}, not ${orgDomain(from)}. Receivers may not count it.`, [found[0]!.rec]);
    }
    // No headers to read: look for keys at the usual names.
    const res = await Promise.allSettled(FALLBACK_SELECTORS.map((s) => txt(`${s}._domainkey.${from}`)));
    for (let i = 0; i < res.length; i++) {
      const r = res[i]!;
      const rec = r.status === "fulfilled" ? keyOk(r.value) : undefined;
      if (rec) return mkCheck("dkim", T, 3, "warning", `Found a key for selector ${FALLBACK_SELECTORS[i]}; upload the .eml to check the signature.`, [rec]);
    }
    return unchecked("dkim", T, 3, res.some((r) => r.status === "rejected") ? NO_ANSWER : "No key at the usual names. Upload the .eml to check the signature.");
  }

  async function dmarc(): Promise<Check> {
    const T = "DMARC policy";
    const names = [from, orgDomain(from)].filter((n, i, a) => a.indexOf(n) === i);
    for (const n of names) {
      const recs = (await txt("_dmarc." + n)).filter((r) => /^v=DMARC1\b/i.test(r.trim()));
      if (recs.length === 0) continue;
      if (recs.length > 1) return mkCheck("dmarc", T, 3, "fail", `_dmarc.${n} has ${recs.length} DMARC records. There must be only one.`, recs);
      // The organisation's record speaks for its subdomains with sp=, when it has one.
      const t = tags(recs[0]!), tag = n !== from && t.has("sp") ? "sp" : "p";
      const p = (t.get(tag) ?? "").toLowerCase();
      if (p === "quarantine" || p === "reject") return mkCheck("dmarc", T, 3, "pass", `DMARC is on and tells receivers to ${p} mail that fails.`, recs);
      return mkCheck("dmarc", T, 3, "warning", p === "none" ? `DMARC is set to watch only (${tag}=none). It doesn't stop forged mail.` : "The DMARC record has no clear policy.", recs);
    }
    return mkCheck("dmarc", T, 3, "fail", `${from} has no DMARC record.`);
  }

  async function mx(): Promise<Check> {
    const T = "Mail servers (MX)";
    const rs = await mxOf(from);
    const real = rs.filter((r) => r.exchange.replace(/\.$/, "") !== "");
    if (real.length === 0) return mkCheck("mx", T, 2, "fail", rs.length ? `${from} says it takes no mail (null MX), so nobody can reply.` : `${from} has no mail servers, so replies would bounce.`);
    return mkCheck("mx", T, 2, "pass", "The sender's domain has mail servers for replies.", real.slice(0, 3).map((r) => `${r.priority} ${r.exchange}`));
  }

  const run = async (id: string, title: string, weight: number, f: () => Promise<Check>) => { try { return await f(); } catch { return unchecked(id, title, weight); } };
  try {
    if (!from || !from.includes(".")) {
      const why = "The email has no sender address to look up.";
      return [unchecked("spf", "SPF record", 3, why), unchecked("dkim", "DKIM signature", 3, why), unchecked("dmarc", "DMARC policy", 3, why), unchecked("mx", "Mail servers (MX)", 2, why)];
    }
    return await Promise.all([run("spf", "SPF record", 3, spf), run("dkim", "DKIM signature", 3, dkim), run("dmarc", "DMARC policy", 3, dmarc), run("mx", "Mail servers (MX)", 2, mx)]);
  } finally { clearTimeout(timer); }
}
