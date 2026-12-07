"use client";

// Admin › Websites' controls: a site's card (snippet, live status from the
// relay, settings that save themselves, remove), the form that adds a site,
// and the signal-strength settings. The status comes from the engine
// (/__climbos/sites/status), polled every 3 s only while the window is
// visible; looking at a new or changed site also registers it with the relay.

import { useRouter } from "next/navigation";
import { useState } from "react";
import { removeSite, saveSite, saveSiteBands, saveSiteSettings } from "@/app/site-actions";
import { SaveStatus, useAutosave } from "@/components/autosave";
import { Button, Disclosure, ErrorText, Field, NumberInput, Pill, RadioGroup, Select, Switch, inputClass, textareaClass } from "@/components/ui";
import { ActionForm } from "../action-form";
import { useVisiblePoll } from "@/lib/visible-poll";
import { BAND_LABEL } from "@climbos/leads/intel";
import { DEFAULT_PAGE_PATTERNS, DEFAULT_SITE_BANDS, PAGE_KINDS, PAGE_KIND_LABEL, SITE_RELAY, SITE_SIGNALS, SITE_SIGNAL_HELP, SITE_SIGNAL_LABEL, siteSnippet, type PageKind } from "@climbos/leads/site";

export type SiteValues = {
  id: string;
  workspace_id: string;
  name: string;
  domains: string[];
  site_key: string;
  consent_mode: "banner" | "external";
  strict: boolean;
  page_rules: { prefix: string; kind: PageKind }[];
  add_contacts: boolean;
  /** People added from forms at most a day, and today's held-back count (20261207101000). */
  form_contacts_daily_max?: number;
  form_contacts_day?: string | null;
  form_contacts_held?: number;
  retention_days: number;
  banner_text: string | null;
  policy_url: string | null;
  last_event_at: string | null;
  relay_error: string | null;
  /** Companies visiting the site (20261229000000): on, free lookups a day, paid lookups past them. */
  reveal_companies?: boolean;
  reveal_daily_max?: number;
  reveal_paid?: boolean;
};

type Editable = {
  workspace: string;
  name: string;
  domains: string;
  consent: "banner" | "external";
  strict: boolean;
  add_contacts: boolean;
  form_cap: number;
  reveal: boolean;
  reveal_max: number;
  reveal_paid: boolean;
  retention: number;
  banner_text: string;
  policy_url: string;
  rules: { prefix: string; kind: PageKind }[];
};

const DEFAULT_BANNER = "May we remember your visits to this site? It shows us which pages help, and links them to you if you send us a form. Nothing is shared with other companies.";

function toForm(v: Editable, site?: string): FormData {
  const fd = new FormData();
  fd.set("workspace", v.workspace);
  if (site) fd.set("site", site);
  fd.set("name", v.name);
  fd.set("domains", v.domains);
  fd.set("consent", v.consent);
  if (v.strict) fd.set("strict", "on");
  if (v.add_contacts) fd.set("add_contacts", "on");
  fd.set("form_cap", String(v.form_cap));
  if (v.reveal) fd.set("reveal", "on");
  fd.set("reveal_max", String(v.reveal_max));
  if (v.reveal && v.reveal_paid) fd.set("reveal_paid", "on");
  fd.set("retention", String(v.retention));
  fd.set("banner_text", v.banner_text);
  fd.set("policy_url", v.policy_url);
  v.rules.forEach((r, i) => {
    fd.set(`rule_prefix_${i}`, r.prefix);
    fd.set(`rule_kind_${i}`, r.kind);
  });
  return fd;
}

/** Why the values can't be saved yet, or null. */
function problemOf(v: Editable): string | null {
  if (!v.name.trim()) return "Give the website a name.";
  if (!v.domains.trim()) return "Add at least one domain, like example.com.";
  if (v.retention < 30 || v.retention > 365) return "Keep website visits for 30 to 365 days.";
  if (!Number.isInteger(v.reveal_max) || v.reveal_max < 1 || v.reveal_max > 10_000) return "Up to 10,000 free lookups a day, at least 1.";
  // As the relay keeps it (apps/relay/src/site.ts): no spaces, quotes or angle brackets.
  if (v.policy_url.trim() && !/^https:\/\/[^\s"'<>]{1,490}$/.test(v.policy_url.trim())) return "The privacy policy link must start with https:// and can't contain spaces, quotes or angle brackets.";
  if (v.rules.some((r) => r.prefix.trim() && !/^\/?[A-Za-z0-9._~/%-]{0,199}$/.test(r.prefix.trim()))) return "Page rules are paths like /plans.";
  return null;
}

const KIND_OPTIONS = PAGE_KINDS.map((k) => ({ value: k, label: PAGE_KIND_LABEL[k] }));
const DEFAULTS_HINT = DEFAULT_PAGE_PATTERNS.slice(0, 6)
  .map((p) => `${p.example} is ${PAGE_KIND_LABEL[p.kind].toLowerCase()}`)
  .join(", ");

function SiteFields({ v, set, workspaces }: { v: Editable; set: (next: Editable, now?: boolean) => void; workspaces?: { value: string; label: string }[] }) {
  return (
    <div className="flex flex-col gap-4">
      {workspaces && workspaces.length > 1 ? (
        <Field label="Workspace">
          <Select aria-label="Workspace" options={workspaces} value={v.workspace} onValueChange={(w) => set({ ...v, workspace: w }, true)} />
        </Field>
      ) : null}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name">
          <input className={inputClass} value={v.name} maxLength={100} placeholder="Main website" onChange={(e) => set({ ...v, name: e.target.value })} />
        </Field>
        <Field label="Domains" hint="Subdomains are included.">
          <input className={inputClass} value={v.domains} placeholder="example.com" onChange={(e) => set({ ...v, domains: e.target.value })} />
        </Field>
      </div>
      <Field label="Consent">
        <RadioGroup
          value={v.consent}
          onValueChange={(c) => set({ ...v, consent: c as Editable["consent"] }, true)}
          options={[
            { value: "banner", label: "Show climbOS's banner", description: "A small Accept or Decline box at the bottom of the page." },
            { value: "external", label: "My site already has a consent tool", description: "It calls climbos.consent(true) when the visitor agrees, and climbos.consent(false) when they don't." },
          ]}
        />
      </Field>
      {v.consent === "banner" ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Banner text">
            <textarea className={textareaClass} rows={3} maxLength={300} value={v.banner_text} placeholder={DEFAULT_BANNER} onChange={(e) => set({ ...v, banner_text: e.target.value })} />
          </Field>
          <Field label="Privacy policy link">
            <input className={inputClass} value={v.policy_url} placeholder="https://example.com/privacy" onChange={(e) => set({ ...v, policy_url: e.target.value })} />
          </Field>
        </div>
      ) : null}
      <Switch checked={v.strict} onCheckedChange={(c) => set({ ...v, strict: c }, true)} label="Strict" description="Nothing at all before consent. Off counts an anonymous page view (no id, nothing stored)." />
      <Switch checked={v.add_contacts} onCheckedChange={(c) => set({ ...v, add_contacts: c }, true)} label="Add people from forms" description="Someone who sends a form with their email and isn't in Leads is added as a person." />
      {v.add_contacts ? (
        <Field label="Add at most" hint="People a day, 1 to 1,000. Past it, visitors keep their email and are linked when that person is added another way.">
          <NumberInput min={1} max={1000} step={10} value={v.form_cap} aria-label="People added from forms a day" onValueChange={(n) => set({ ...v, form_cap: n ?? 50 })} />
        </Field>
      ) : null}
      <Switch
        checked={v.reveal}
        onCheckedChange={(c) => set({ ...v, reveal: c, reveal_paid: c && v.reveal_paid }, true)}
        label="Show companies that visit"
        description="The company behind a consenting visitor's network, never the person. ISPs, mobile networks and VPNs are skipped."
      />
      {v.reveal ? (
        <div className="flex flex-col gap-4 border-l-2 border-line pl-4">
          <Field label="Free lookups a day" hint="1 to 10,000. Kept within the lookup service's free allowance; repeat visits from a network are free.">
            <NumberInput min={1} max={10_000} step={50} value={v.reveal_max} aria-label="Free company lookups a day" onValueChange={(n) => set({ ...v, reveal_max: n ?? 500 })} />
          </Field>
          <Switch
            checked={v.reveal_paid}
            onCheckedChange={(c) => set({ ...v, reveal_paid: c }, true)}
            label="Pay for more lookups"
            description="Past the free ones, within the team's monthly cap in Admin › Data sources."
          />
          <p className="text-meta text-fg-2">Add a line to your privacy policy: with consent, the visitor's network is matched to a company; the address is never kept.</p>
        </div>
      ) : null}
      <Field label="Keep visits for" hint="Days, 30 to 365. Signals stay as evidence.">
        <NumberInput min={30} max={365} step={30} value={v.retention} aria-label="Days to keep website visits" onValueChange={(n) => set({ ...v, retention: n ?? 90 })} />
      </Field>
      <div className="flex flex-col gap-2">
        <p className="text-ui font-medium">Page rules</p>
        <p className="text-meta text-fg-2">Without rules, climbOS reads the address: {DEFAULTS_HINT}, and so on. Add a rule where yours differ.</p>
        {v.rules.map((r, i) => (
          <div key={i} className="flex items-center gap-2">
            <input
              className={`${inputClass} min-w-0 flex-1`}
              value={r.prefix}
              aria-label="Path"
              placeholder="/plans"
              onChange={(e) => set({ ...v, rules: v.rules.map((x, j) => (j === i ? { ...x, prefix: e.target.value } : x)) })}
            />
            <Select aria-label="Page kind" className="w-44" options={KIND_OPTIONS} value={r.kind} onValueChange={(k) => set({ ...v, rules: v.rules.map((x, j) => (j === i ? { ...x, kind: k as PageKind } : x)) }, true)} />
            <Button type="button" variant="ghost" size="sm" onClick={() => set({ ...v, rules: v.rules.filter((_, j) => j !== i) }, true)}>
              Remove
            </Button>
          </div>
        ))}
        {v.rules.length < 50 ? (
          <Button type="button" variant="secondary" size="sm" className="self-start" onClick={() => set({ ...v, rules: [...v.rules, { prefix: "", kind: "pricing" }] })}>
            Add a rule
          </Button>
        ) : null}
      </div>
    </div>
  );
}

const editableOf = (s: SiteValues): Editable => ({
  workspace: s.workspace_id,
  name: s.name,
  domains: s.domains.join(", "),
  consent: s.consent_mode,
  strict: s.strict,
  add_contacts: s.add_contacts,
  form_cap: s.form_contacts_daily_max ?? 50,
  reveal: s.reveal_companies ?? false,
  reveal_max: s.reveal_daily_max ?? 500,
  reveal_paid: s.reveal_paid ?? false,
  retention: s.retention_days,
  banner_text: s.banner_text ?? "",
  policy_url: s.policy_url ?? "",
  rules: s.page_rules ?? [],
});

/** Settings of an existing site: they save themselves. */
function SiteSettings({ site }: { site: SiteValues }) {
  const [v, setV] = useState<Editable>(() => editableOf(site));
  const auto = useAutosave<string>({
    initial: JSON.stringify(editableOf(site)),
    delay: 900,
    validate: (json) => problemOf(JSON.parse(json) as Editable),
    save: (json) => saveSiteSettings(toForm({ ...(JSON.parse(json) as Editable), rules: (JSON.parse(json) as Editable).rules.filter((r) => r.prefix.trim()) }, site.id)),
  });
  const set = (next: Editable, now = false) => {
    setV(next);
    if (now) void auto.commit(JSON.stringify(next));
    else auto.change(JSON.stringify(next));
  };
  const problem = auto.state.status === "invalid" ? auto.state.message : null;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-meta text-fg-2">Changes save themselves and reach the script within 5 minutes.</p>
        <SaveStatus state={auto.state} onRetry={() => void auto.retry()} />
      </div>
      {problem ? (
        <p role="alert" className="rounded-chip bg-amber-soft px-3 py-2 text-meta text-amber">
          {problem}
        </p>
      ) : null}
      <SiteFields v={v} set={set} />
      {heldToday(site) ? (
        <p className="text-meta text-amber">
          {heldToday(site)} {heldToday(site) === 1 ? "person wasn't" : "people weren't"} added from forms today: the daily limit was reached.
        </p>
      ) : null}
    </div>
  );
}

/** People held back by the daily cap today (UTC, as ingestion counts). */
const heldToday = (s: SiteValues) => (s.form_contacts_day === new Date().toISOString().slice(0, 10) ? (s.form_contacts_held ?? 0) : 0);

export function AddSiteForm({ workspaces }: { workspaces: { value: string; label: string }[] }) {
  const router = useRouter();
  const blank: Editable = { workspace: workspaces[0]?.value ?? "", name: "", domains: "", consent: "banner", strict: true, add_contacts: true, form_cap: 50, reveal: false, reveal_max: 500, reveal_paid: false, retention: 90, banner_text: "", policy_url: "", rules: [] };
  const [v, setV] = useState<Editable>(blank);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const add = async () => {
    const problem = problemOf(v);
    if (problem) return setError(problem);
    setBusy(true);
    setError(null);
    const r = await saveSite(undefined, toForm({ ...v, rules: v.rules.filter((x) => x.prefix.trim()) })).finally(() => setBusy(false));
    if (r?.error) return setError(r.error);
    setV(blank);
    router.refresh();
  };
  if (!workspaces.length) return <p className="text-meta text-fg-2">Create a workspace first.</p>;
  return (
    <div className="flex flex-col gap-4">
      <SiteFields v={v} set={(next) => setV(next)} workspaces={workspaces} />
      <ErrorText>{error}</ErrorText>
      <Button type="button" className="self-start" pending={busy} onClick={() => void add()}>
        Add website
      </Button>
    </div>
  );
}

/** The relay's company lookups for a site (apps/relay/src/reveal.ts): today's counts and, with paid lookups, the team's spend. */
export type RevealStatus = {
  on: boolean;
  ready: boolean;
  provider: string | null;
  dailyMax: number;
  paid?: boolean;
  ledger?: { spent: number; cap: number; month: string } | null;
  today: { lookups: number; paid?: number; cached: number; matched: number; skipped: number; capped: number; errors: number };
};

type Status = {
  relay: { registered: boolean; queued: number; lastEventAt: number | null; accepted: number; rejected: Record<string, number>; lastRejectedOrigin: string | null; reveal?: RevealStatus } | null;
  relayError?: string;
  base?: string;
  synced: string | null;
  error: string | null;
  pulledAt: string | null;
  pulls: boolean;
};

export function ago(ms: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86_400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86_400)} days ago`;
}

const usd = (x: number) => `$${x.toFixed(x < 10 ? 2 : 0)}`;

/** The company lookups line under a site's status, or null when reveal is off. One line, no numbers made up. */
export function describeReveal(r: RevealStatus | undefined): { tone: "good" | "warn"; text: string } | null {
  if (!r?.on) return null;
  if (!r.ready) return { tone: "warn", text: "Company lookups are waiting for the climbOS cloud's lookup key; nothing is looked up until it's set." };
  const t = r.today;
  const parts = [`${t.matched} ${t.matched === 1 ? "company" : "companies"} found today`, `${t.lookups} of ${r.dailyMax} free lookups used`];
  if (r.paid) parts.push(`${t.paid ?? 0} paid`);
  if (t.capped) parts.push(`${t.capped} not looked up (limit reached)`);
  const ledger = r.paid && r.ledger ? r.ledger : null;
  const nearCap = ledger && ledger.cap > 0 && ledger.spent >= ledger.cap * 0.8;
  if (ledger) parts.push(`${usd(ledger.spent)} of ${usd(ledger.cap)} this month`);
  return { tone: nearCap || t.capped ? "warn" : "good", text: `${parts.join(", ")}.` };
}

/** What the relay says about a site, in words: live, waiting, refused, or unreachable. */
export function describeStatus(st: Status | null, now = Date.now()): { tone: "good" | "warn" | "busy" | "bad"; text: string; detail: string | null } {
  if (!st) return { tone: "busy", text: "Checking…", detail: null };
  if (!st.relay) return { tone: "bad", text: "Can't reach the climbOS cloud", detail: st.relayError ?? st.error ?? null };
  if (!st.relay.registered) return { tone: "warn", text: "Not live yet", detail: st.error ?? "climbOS is registering this site with the climbOS cloud." };
  const refused = st.relay.rejected.origin ?? 0;
  const refusedNote = refused && st.relay.lastRejectedOrigin ? `${refused} ${refused === 1 ? "event" : "events"} came from ${st.relay.lastRejectedOrigin}, which isn't one of this site's domains.` : null;
  if (st.relay.lastEventAt) {
    const waiting = st.relay.queued ? `${st.relay.queued} waiting for ${st.pulls ? "this Mac" : "your sending Mac"}.` : null;
    return { tone: "good", text: `We received an event ${ago(st.relay.lastEventAt, now)}`, detail: [waiting, refusedNote].filter(Boolean).join(" ") || null };
  }
  return {
    tone: refused ? "warn" : "busy",
    text: "Waiting for the first event",
    detail: refusedNote ?? "Open your site in a browser and accept the banner (or agree in your consent tool). This updates by itself.",
  };
}

const DOT = { good: "bg-leaf", warn: "bg-amber", busy: "bg-fg-3", bad: "bg-red" } as const;

function SiteStatus({ siteId, onBase }: { siteId: string; onBase: (base: string) => void }) {
  const [st, setSt] = useState<Status | null>(null);
  const [checking, setChecking] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const post = async (path: string) => {
    const r = await fetch(path, { method: "POST", body: JSON.stringify({ siteId }), headers: { "content-type": "application/json" }, cache: "no-store" });
    const out = (await r.json()) as Record<string, unknown>;
    if (!r.ok) throw new Error(String(out.message ?? "That didn't work."));
    return out;
  };
  useVisiblePoll(async () => {
    const out = (await post("/__climbos/sites/status")) as Status;
    setSt(out);
    if (out.base) onBase(out.base);
  }, 3000);
  const check = async () => {
    setChecking(true);
    setNote(null);
    try {
      const r = (await post("/__climbos/sites/check")) as { pulled: number; pulls: boolean; errors: string[] };
      setNote(r.errors[0] ?? (r.pulls ? `Collected ${r.pulled} ${r.pulled === 1 ? "event" : "events"}.` : "Your sending Mac collects events every 5 minutes."));
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setChecking(false);
    }
  };
  const d = describeStatus(st);
  const reveal = describeReveal(st?.relay?.reveal);
  return (
    <div className="flex items-start gap-3 rounded-card border border-line px-4 py-3">
      <span aria-hidden className={`mt-1.5 size-2 shrink-0 rounded-full ${DOT[d.tone]} ${d.tone === "busy" ? "animate-pulse" : ""}`} />
      <div className="min-w-0 flex-1" aria-live="polite">
        <p className="truncate text-ui font-medium text-fg">{d.text}</p>
        {d.detail ? <p className="text-meta text-fg-2">{d.detail}</p> : null}
        {note ? <p className="text-meta text-fg-2">{note}</p> : null}
        {reveal ? <p className={`text-meta ${reveal.tone === "warn" ? "text-amber" : "text-fg-2"}`}>{reveal.text}</p> : null}
      </div>
      <Button size="sm" variant="secondary" pending={checking} onClick={() => void check()}>
        Check now
      </Button>
    </div>
  );
}

function Snippet({ siteKey, base }: { siteKey: string; base: string }) {
  const code = siteSnippet(siteKey, base);
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex flex-col gap-2">
      <p className="text-meta text-fg-2">Paste this into the &lt;head&gt; of every page. Tag buttons with data-climbos-cta=&quot;Label&quot; to count clicks on them.</p>
      <textarea readOnly value={code} rows={3} aria-label="Snippet" className="w-full rounded-control border border-line-2 bg-surface-2 p-2 font-mono text-code text-fg" onFocus={(e) => e.currentTarget.select()} />
      <Button
        size="sm"
        variant="secondary"
        className="self-start"
        onClick={() =>
          void navigator.clipboard.writeText(code).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          })
        }
      >
        {copied ? "Copied" : "Copy snippet"}
      </Button>
    </div>
  );
}

export function SiteCard({ site, workspaceName }: { site: SiteValues; workspaceName: string | null }) {
  const [base, setBase] = useState(SITE_RELAY);
  return (
    <section className="flex flex-col gap-4 rounded-card border border-line p-4" aria-label={site.name}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="min-w-0">
          <h2 className="truncate text-section-title text-fg">{site.name}</h2>
          <p className="truncate text-meta text-fg-2">
            {site.domains.join(", ")}
            {workspaceName ? ` · ${workspaceName}` : ""}
          </p>
        </div>
        <div className="flex gap-1.5">
          <Pill>{site.consent_mode === "banner" ? "climbOS banner" : "Your consent tool"}</Pill>
          {site.strict ? <Pill>Strict</Pill> : null}
        </div>
      </div>
      <SiteStatus siteId={site.id} onBase={setBase} />
      <Snippet siteKey={site.site_key} base={base} />
      <Disclosure summary="Settings">
        <div className="pt-3">
          <SiteSettings site={site} />
        </div>
      </Disclosure>
      <ActionForm action={removeSite} submit="Remove website" variant="danger" size="sm" confirm={`Remove ${site.name}? The script stops sending, its waiting events are deleted, and its visits go. Signals already recorded stay.`}>
        <input type="hidden" name="site" value={site.id} />
      </ActionForm>
    </section>
  );
}

const BAND_OPTIONS = [
  ...(["very_high", "high", "medium", "low", "very_low"] as const).map((b) => ({ value: b, label: BAND_LABEL[b] })),
  { value: "off", label: "Off" },
];

/** How strong each website signal is for a workspace; saves itself. */
export function BandsForm({ workspaceId, initial }: { workspaceId: string; initial: Record<string, string> }) {
  const full = Object.fromEntries(SITE_SIGNALS.map((s) => [s, initial[s] ?? DEFAULT_SITE_BANDS[s]]));
  const [v, setV] = useState<Record<string, string>>(full);
  const auto = useAutosave<string>({
    initial: JSON.stringify(full),
    save: (json) => {
      const fd = new FormData();
      fd.set("workspace", workspaceId);
      // Only what differs from the defaults is stored, so later default changes still reach the rest.
      for (const [k, b] of Object.entries(JSON.parse(json) as Record<string, string>)) if (b !== DEFAULT_SITE_BANDS[k as keyof typeof DEFAULT_SITE_BANDS]) fd.set(`band_${k}`, b);
      return saveSiteBands(fd);
    },
  });
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-meta text-fg-2">Changes save themselves; signals already recorded take the new strength within 5 minutes.</p>
        <SaveStatus state={auto.state} onRetry={() => void auto.retry()} />
      </div>
      <div className="flex flex-col divide-y divide-line">
        {SITE_SIGNALS.map((s) => (
          <div key={s} className="flex items-center justify-between gap-3 py-2">
            <div className="min-w-0">
              <p className="truncate text-ui">{SITE_SIGNAL_LABEL[s]}</p>
              <p className="truncate text-meta text-fg-2">{SITE_SIGNAL_HELP[s]}</p>
            </div>
            <Select
              aria-label={`${SITE_SIGNAL_LABEL[s]}: strength`}
              className="w-36 shrink-0"
              options={BAND_OPTIONS}
              value={v[s]}
              onValueChange={(b) => {
                const next = { ...v, [s]: b };
                setV(next);
                void auto.commit(JSON.stringify(next));
              }}
            />
          </div>
        ))}
      </div>
    </div>
  );
}
