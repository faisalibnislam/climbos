import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { blocklistExplanation, blocklistsFor, mailboxHealth, suggestedRecords, warmupStage, type BlocklistResult, type DomainCheck, type MailboxHealth } from "@climbos/outreach";
import { Disclosure } from "@/components/ui/disclosure";
import { Banner, EmptyState, PageBody, PageSkeleton, Section, Stat, StatGrid } from "@/components/ui/page";
import { ButtonLink, Pill } from "@/components/ui";
import { IconMail } from "@/components/icons";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { DomainCheckButton, PlacementButton, TrackingHostField } from "./controls";

export const metadata: Metadata = { title: "Deliverability" };

type Props = { params: Promise<{ slug: string }> };

export default function Deliverability(props: Props) {
  return (
    <Suspense fallback={<PageSkeleton tiles={4} rows={4} header={false} label="Loading deliverability" />}>
      <Content {...props} />
    </Suspense>
  );
}

// Where a tracking CNAME points: the relay (apps/relay, sync.climbos.app).
const TRACKING_TARGET = "sync.climbos.app";

type Domain = { domain: string; providers: string[]; checks: DomainCheck[]; blocklists: BlocklistResult[]; checked_at: string | null; tracking_host: string | null };
type Mailbox = {
  id: string;
  address: string;
  provider: string;
  status: string;
  health_score: number | null;
  health: { band?: string; sent_7d?: number; bounces_7d?: number; complaints_7d?: number };
  daily_limit: number;
  capabilities: string[];
  warmup_enabled: boolean;
  warmup_started_at: string | null;
  warmup_slow: boolean;
  warmup_target: number;
};
type WarmupNumbers = { available: boolean; can_modify?: boolean; partners?: number; sent_today?: number; inbox_14d: number; spam_14d: number };
type Setup = { mailboxes: number; domains_checked: number; placement_providers: string[]; dmarc_seed: boolean; blocklists: string[]; warmup_on: boolean; warmup_mailboxes: number; warmup_domains: number };
type Test = { id: string; mailbox_id: string; status: string; summary: { inbox?: number; promotions?: number; spam?: number; missing?: number; by_provider?: Record<string, { inbox: number; promotions: number; spam: number; missing: number }> }; created_at: string };
type Dmarc = { domain: string; messages: number; aligned: number; failed: number; quarantined: number; rejected: number };
type Overview = { daily: { day: string; sent: number; replies: number; bounces: number }[] };

/** An ISO date n days back (outside the component, which must stay pure). */
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
const pct = (n: number, d: number) => (d > 0 ? `${Math.round((n / d) * 1000) / 10}%` : "–");
const DOT = { pass: "bg-leaf", warn: "bg-amber", fail: "bg-red" } as const;
const PROVIDER = { gmail: "Gmail", outlook: "Outlook", yahoo: "Yahoo" } as Record<string, string>;
const dateTime = (s: string) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(s));

async function Content({ params }: Props) {
  const { slug } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const since = daysAgo(30);
  const [domains, mailboxes, tests, dmarc, overview] = await Promise.all([
    supabase.from("outreach_domains").select("domain, providers, checks, blocklists, checked_at, tracking_host").eq("workspace_id", ws.id).order("domain"),
    supabase
      .from("outreach_mailboxes")
      .select("id, address, provider, status, health_score, health, daily_limit, capabilities, warmup_enabled, warmup_started_at, warmup_slow, warmup_target")
      .eq("workspace_id", ws.id)
      .order("address"),
    supabase.from("outreach_placement_tests").select("id, mailbox_id, status, summary, created_at").eq("workspace_id", ws.id).order("created_at", { ascending: false }).limit(20),
    supabase.from("outreach_dmarc_reports").select("domain, messages, aligned, failed, quarantined, rejected").eq("workspace_id", ws.id).gte("end_at", since),
    supabase.rpc("outreach_overview", { ws: ws.id }),
  ]);
  for (const r of [domains, mailboxes, tests, dmarc, overview]) if (r.error) throw new Error(r.error.message);
  const [setupRes, ...warmupRes] = await Promise.all([
    supabase.rpc("outreach_deliverability_setup", { ws: ws.id }),
    ...((mailboxes.data ?? []) as Mailbox[]).map((m) => supabase.rpc("outreach_warmup_stats", { mailbox: m.id })),
  ]);
  if (setupRes.error) throw new Error(setupRes.error.message);
  const setup = setupRes.data as Setup;
  const ds = (domains.data ?? []) as Domain[];
  const ms = (mailboxes.data ?? []) as Mailbox[];
  const ts = (tests.data ?? []) as Test[];
  const reports = (dmarc.data ?? []) as Dmarc[];
  const daily = ((overview.data ?? { daily: [] }) as Overview).daily;
  const canEdit = ws.role !== "viewer";

  if (!ms.length) {
    return (
      <PageBody width="dashboard">
        <EmptyState
          icon={<IconMail />}
          title="Connect a mailbox first"
          body="climbOS checks the domains your mailboxes send from and where your emails land once you've connected one."
          action={<ButtonLink href={`/app/${slug}/outreach/mailboxes`}>Connect a mailbox</ButtonLink>}
        />
      </PageBody>
    );
  }

  const sent = ms.reduce((s, m) => s + (m.health?.sent_7d ?? 0), 0);
  const bounces = ms.reduce((s, m) => s + (m.health?.bounces_7d ?? 0), 0);
  const complaints = ms.reduce((s, m) => s + (m.health?.complaints_7d ?? 0), 0);
  const replies = daily.slice(-7).reduce((s, d) => s + d.replies, 0);
  const done = ts.filter((t) => t.status === "done");
  const landed = done.reduce((s, t) => s + (t.summary.inbox ?? 0) + (t.summary.promotions ?? 0), 0);
  const copies = done.reduce((s, t) => s + (t.summary.inbox ?? 0) + (t.summary.promotions ?? 0) + (t.summary.spam ?? 0) + (t.summary.missing ?? 0), 0);
  const mailboxOf = new Map(ms.map((m) => [m.id, m.address]));
  const now = new Date();
  const domainOf = new Map(ds.map((d) => [d.domain, d]));
  const rows = ms.map((m, i) => {
    const w = (warmupRes[i]?.data ?? null) as WarmupNumbers | null;
    const stage = warmupStage(
      {
        available: w?.available === true,
        enabled: m.warmup_enabled,
        canModify: w?.can_modify ?? m.capabilities.includes("modify"),
        needsSignIn: m.status === "error",
        partners: w?.partners ?? 0,
        startedAt: m.warmup_started_at ? new Date(m.warmup_started_at) : null,
        slow: m.warmup_slow,
        target: m.warmup_target,
        delivered14d: (w?.inbox_14d ?? 0) + (w?.spam_14d ?? 0),
        spam14d: w?.spam_14d ?? 0,
      },
      now,
    );
    const d = domainOf.get(m.address.split("@")[1] ?? "");
    const checked = d?.checked_at ? d : null;
    const health = mailboxHealth({ address: m.address, needsSignIn: m.status === "error", warmup: stage, checks: checked?.checks ?? null, blocklists: checked ? blocklistsFor(m.address, checked.blocklists) : null });
    return { m, stage, health, warmupToday: w?.sent_today ?? 0 };
  });
  const missing = setupSteps(setup, slug);

  return (
    <PageBody width="dashboard" className="flex flex-col gap-section">
      <StatGrid count={4}>
        <Stat label="Inbox placement" value={pct(landed, copies)} sparkline={<Bars values={done.slice(0, 14).reverse().map((t) => ((t.summary.inbox ?? 0) / Math.max(1, (t.summary.inbox ?? 0) + (t.summary.spam ?? 0) + (t.summary.promotions ?? 0) + (t.summary.missing ?? 0))) * 100)} />} />
        <Stat label="Bounce rate, 7 days" value={pct(bounces, sent)} delta={sent >= 20 ? { label: bounces / sent >= 0.03 ? "High" : "Healthy", tone: bounces / sent >= 0.03 ? "bad" : "good" } : undefined} sparkline={<Bars values={daily.map((d) => d.bounces)} />} />
        <Stat label="Spam complaints, 7 days" value={complaints.toLocaleString("en-GB")} delta={complaints ? { label: "Look into it", tone: "bad" } : undefined} />
        <Stat label="Replies, 7 days" value={replies.toLocaleString("en-GB")} sparkline={<Bars values={daily.map((d) => d.replies)} />} />
      </StatGrid>

      {missing.length ? (
        <Section title="Finish setting up" description="What deliverability results still need before they can show.">
          <ul className="divide-y divide-line rounded-card border border-line bg-surface">
            {missing.map((step) => (
              <li key={step.key} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                <p className="min-w-0 flex-1 text-ui">
                  <span className="font-medium">{step.title}</span> <span className="text-fg-2">{step.body}</span>
                </p>
                {step.href && canEdit ? (
                  <ButtonLink href={step.href} variant="secondary" size="sm">
                    {step.action}
                  </ButtonLink>
                ) : null}
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      <Section title="Mailbox health" description="Warm-up, daily limits, blocklists and domain checks for each mailbox, with what to do next.">
        <div className="overflow-x-auto rounded-card border border-line">
          <table className="w-full text-ui">
            <thead className="bg-surface-2 text-meta text-fg-2">
              <tr>
                <th scope="col" className="px-4 py-2 text-left font-medium">Mailbox</th>
                <th scope="col" className="px-4 py-2 text-left font-medium">Warm-up</th>
                <th scope="col" className="hidden px-4 py-2 text-right font-medium md:table-cell">Daily limit</th>
                <th scope="col" className="px-4 py-2 text-left font-medium">Blocklists</th>
                <th scope="col" className="hidden px-4 py-2 text-left font-medium lg:table-cell">SPF, DKIM, DMARC</th>
                <th scope="col" className="px-4 py-2 text-left font-medium">Next step</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map(({ m, stage, health, warmupToday }) => (
                <tr key={m.id} className="align-top">
                  <td className="px-4 py-3 font-medium [overflow-wrap:anywhere]">{m.address}</td>
                  <td className="px-4 py-3">
                    <div className="flex flex-col items-start gap-1">
                      <Pill tone={stage.tone}>{stage.label}</Pill>
                      {stage.stage === "warming" || stage.stage === "ready" || stage.stage === "needs_attention" ? (
                        <span className="text-meta text-fg-2">
                          {stage.stage === "ready" ? "Warmed up" : `Day ${stage.day} of ${stage.of}`}, {warmupToday} of about {stage.planToday} today
                        </span>
                      ) : null}
                    </div>
                  </td>
                  <td className="tnum hidden px-4 py-3 text-right md:table-cell">
                    {m.daily_limit} <span className="text-fg-2">cold a day</span>
                  </td>
                  <td className="px-4 py-3">
                    <BlocklistCell b={health.blocklist} />
                  </td>
                  <td className="hidden px-4 py-3 lg:table-cell">
                    <AuthCell auth={health.auth} />
                  </td>
                  <td className="px-4 py-3 text-fg-2">
                    {health.next.kind === "none" ? <span>{health.next.text}</span> : <NextStep slug={slug} mailbox={m.id} next={health.next} />}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      <Section
        title="Domain checks"
        description="What mail servers look for before they trust your emails."
        actions={canEdit ? <DomainCheckButton slug={slug} /> : null}
      >
        {!ds.length ? (
          <Banner tone="info">We haven&apos;t checked your domains yet. Run the checks to see how they look.</Banner>
        ) : (
          ds.map((d) => (
            <div key={d.domain} className="rounded-card border border-line bg-surface">
              <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-line px-4 py-3">
                <h3 className="text-section-title">{d.domain}</h3>
                <span className="text-meta text-fg-2">{d.checked_at ? `Checked ${dateTime(d.checked_at)}` : "Not checked yet"}</span>
              </div>
              <ul className="divide-y divide-line">
                {d.checks.map((c) => (
                  <li key={c.key} className="flex items-start gap-3 px-4 py-3">
                    <span aria-hidden className={`mt-1.5 size-2 shrink-0 rounded-full ${DOT[c.status]}`} />
                    <div className="min-w-0 flex-1">
                      <p className="text-ui font-medium">
                        {c.name}: <span className="font-normal text-fg-2">{c.detail}</span>
                      </p>
                      {c.fix ? <p className="text-meta text-fg-2">{c.fix}</p> : null}
                    </div>
                    <span className="sr-only">{c.status === "pass" ? "Passing" : c.status === "warn" ? "Couldn't check" : "Needs fixing"}</span>
                  </li>
                ))}
                <li className="flex items-start gap-3 px-4 py-3">
                  <span aria-hidden className={`mt-1.5 size-2 shrink-0 rounded-full ${d.blocklists.some((b) => b.result === "listed") ? "bg-red" : "bg-leaf"}`} />
                  <div className="min-w-0 flex-1 text-ui">
                    {d.blocklists.some((b) => b.result === "listed") ? (
                      d.blocklists
                        .filter((b) => b.result === "listed")
                        .map((b) => (
                          <p key={`${b.id}-${b.target}`}>
                            <span className="text-fg-2">{blocklistExplanation(b)}</span>{" "}
                            {b.removal_url ? (
                              <a className="text-sage underline-offset-2 hover:underline" href={b.removal_url} target="_blank" rel="noreferrer">
                                What to do
                              </a>
                            ) : null}
                          </p>
                        ))
                    ) : (
                      <p>
                        <span className="font-medium">Blocklists:</span> <span className="text-fg-2">
                          {d.blocklists.length
                            ? `not on ${[...new Set(d.blocklists.filter((b) => b.result === "clear").map((b) => b.name))].join(", ") || "any list that answered"}.`
                            : "no free blocklist is switched on."}
                          {d.blocklists.some((b) => b.result === "refused") ? ` ${[...new Set(d.blocklists.filter((b) => b.result === "refused").map((b) => b.name))].join(", ")} didn't answer, which often happens through public DNS servers.` : ""}
                        </span>
                      </p>
                    )}
                  </div>
                </li>
              </ul>
              <div className="border-t border-line px-4 py-3">
                <TrackingHostField slug={slug} domain={d.domain} initial={d.tracking_host ?? ""} target={TRACKING_TARGET} disabled={ws.role !== "owner"} />
              </div>
              {d.checks.some((c) => c.status === "fail" && (c.key === "spf" || c.key === "dmarc")) ? (
                <div className="border-t border-line px-4 py-3">
                  <Disclosure summary="What to send whoever manages your domain">
                    <div className="flex flex-col gap-2 pt-2">
                      <p className="text-meta text-fg-2">Copy this into an email to them. They&apos;ll know what to do with it.</p>
                      <pre className="overflow-x-auto rounded-chip bg-surface-2 p-3 font-mono text-code leading-5">
                        {suggestedRecords(d.domain, d.providers.filter((p): p is "gmail" | "outlook" => p === "gmail" || p === "outlook"))
                          .map((r) => `${r.type} record for ${r.name}:\n${r.value}`)
                          .join("\n\n")}
                      </pre>
                    </div>
                  </Disclosure>
                </div>
              ) : null}
            </div>
          ))
        )}
      </Section>

      <Section title="Domain reports" description="What Gmail, Outlook and Yahoo report about mail sent as your domain, last 30 days.">
        {reports.length ? (
          <div className="grid gap-3 sm:grid-cols-2">
            {[...new Set(reports.map((r) => r.domain))].map((domain) => {
              const rs = reports.filter((r) => r.domain === domain);
              const total = rs.reduce((s, r) => s + r.messages, 0);
              const passed = rs.reduce((s, r) => s + r.aligned, 0);
              const blocked = rs.reduce((s, r) => s + r.quarantined + r.rejected, 0);
              return (
                <div key={domain} className="rounded-card border border-line bg-surface p-4">
                  <p className="text-ui font-medium">{domain}</p>
                  <p className="text-meta text-fg-2">
                    {total.toLocaleString("en-GB")} emails seen, {pct(passed, total)} passed the checks{blocked ? `, ${blocked.toLocaleString("en-GB")} sent to spam or refused` : ""}.
                  </p>
                </div>
              );
            })}
          </div>
        ) : (
          <p className="text-ui text-fg-2">No reports yet. They arrive once your domain policy (DMARC) asks for them, usually a day later.</p>
        )}
      </Section>

      <Section title="Inbox placement tests" description="A test email to Gmail, Outlook and Yahoo inboxes we run, then where each copy landed.">
        <div className="overflow-hidden rounded-card border border-line">
          <table className="w-full text-ui">
            <thead className="bg-surface-2 text-meta text-fg-2">
              <tr>
                <th scope="col" className="px-4 py-2 text-left font-medium">Mailbox</th>
                <th scope="col" className="hidden px-4 py-2 text-left font-medium md:table-cell">Last test</th>
                <th scope="col" className="px-4 py-2 text-left font-medium">Results</th>
                <th scope="col" className="px-4 py-2 text-right font-medium">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {ms.map((m) => {
                const last = ts.find((t) => t.mailbox_id === m.id);
                return (
                  <tr key={m.id}>
                    <td className="px-4 py-3 font-medium [overflow-wrap:anywhere]">{m.address}</td>
                    <td className="hidden px-4 py-3 text-fg-2 md:table-cell">{last ? dateTime(last.created_at) : "–"}</td>
                    <td className="px-4 py-3">
                      {!last ? (
                        <span className="text-fg-2">No test yet</span>
                      ) : last.status !== "done" ? (
                        <span className="text-fg-2">{last.status === "failed" ? "The test couldn't be sent." : "Checking where it landed…"}</span>
                      ) : (
                        <PlacementBar byProvider={last.summary.by_provider ?? {}} />
                      )}
                    </td>
                    <td className="px-4 py-3 text-right">{canEdit && m.status !== "error" ? <PlacementButton slug={slug} mailbox={m.id} /> : null}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {done.length ? <p className="text-meta text-fg-2">Most recent: {mailboxOf.get(done[0]!.mailbox_id) ?? "a mailbox"}, {dateTime(done[0]!.created_at)}.</p> : null}
      </Section>

      <Section title="Sending, last 7 days" description="Each mailbox's health score, sends, bounces and complaints.">
        <div className="overflow-hidden rounded-card border border-line">
          <table className="w-full text-ui">
            <thead className="bg-surface-2 text-meta text-fg-2">
              <tr>
                <th scope="col" className="px-4 py-2 text-left font-medium">Mailbox</th>
                <th scope="col" className="px-4 py-2 text-right font-medium">Health</th>
                <th scope="col" className="hidden px-4 py-2 text-right font-medium sm:table-cell">Sent</th>
                <th scope="col" className="px-4 py-2 text-right font-medium">Bounces</th>
                <th scope="col" className="hidden px-4 py-2 text-right font-medium sm:table-cell">Complaints</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {ms.map((m) => (
                <tr key={m.id}>
                  <td className="px-4 py-3 [overflow-wrap:anywhere]">{m.address}</td>
                  <td className="tnum px-4 py-3 text-right">{m.health_score ?? "–"}</td>
                  <td className="tnum hidden px-4 py-3 text-right sm:table-cell">{m.health?.sent_7d ?? 0}</td>
                  <td className="tnum px-4 py-3 text-right">
                    {m.health?.bounces_7d ?? 0} <span className="text-fg-2">({pct(m.health?.bounces_7d ?? 0, m.health?.sent_7d ?? 0)})</span>
                  </td>
                  <td className="tnum hidden px-4 py-3 text-right sm:table-cell">{m.health?.complaints_7d ?? 0}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>
    </PageBody>
  );
}

/** Inbox (leaf), Promotions (amber), Spam (red), and missing, per provider. */
function PlacementBar({ byProvider }: { byProvider: Record<string, { inbox: number; promotions: number; spam: number; missing: number }> }) {
  return (
    <div className="flex flex-col gap-1.5">
      {Object.entries(byProvider).map(([p, c]) => {
        const total = Math.max(1, c.inbox + c.promotions + c.spam + c.missing);
        const where = c.spam ? "Spam" : c.missing ? "Didn't arrive" : c.promotions ? "Promotions" : "Inbox";
        return (
          <div key={p} className="flex items-center gap-2">
            <span className="w-16 shrink-0 text-meta text-fg-2">{PROVIDER[p] ?? p}</span>
            <span className="flex h-2 w-24 overflow-hidden rounded-full bg-hover" aria-hidden>
              <span className="bg-leaf" style={{ width: `${(c.inbox / total) * 100}%` }} />
              <span className="bg-amber" style={{ width: `${(c.promotions / total) * 100}%` }} />
              <span className="bg-red" style={{ width: `${(c.spam / total) * 100}%` }} />
            </span>
            <span className="text-meta">{where}</span>
          </div>
        );
      })}
    </div>
  );
}

/** A 32px sparkline of bars. */
function Bars({ values }: { values: number[] }) {
  if (values.length < 3 || values.every((v) => v === 0)) return null;
  const max = Math.max(...values, 1);
  return (
    <svg viewBox={`0 0 ${values.length * 4} 32`} preserveAspectRatio="none" className="h-8 w-full" aria-hidden>
      {values.map((v, i) => (
        <rect key={i} x={i * 4} y={32 - (v / max) * 30} width={3} height={(v / max) * 30} className="fill-leaf" />
      ))}
    </svg>
  );
}

/** What the Deliverability page still needs, named exactly (G27). */
function setupSteps(s: Setup, slug: string): { key: string; title: string; body: string; href: string | null; action: string }[] {
  const steps: { key: string; title: string; body: string; href: string | null; action: string }[] = [];
  const admin = "/admin/outreach-engine";
  if (!s.domains_checked) steps.push({ key: "domains", title: "Domain checks haven't run.", body: "Run them below to see SPF, DKIM, DMARC and blocklists.", href: null, action: "" });
  if (!s.blocklists.length) steps.push({ key: "blocklists", title: "No blocklist is switched on.", body: "Switch on the free lists in Admin › Outreach engine.", href: admin, action: "Open Outreach engine" });
  if (!s.warmup_on) steps.push({ key: "warmup", title: "Warm-up is switched off.", body: "Switch it on in Admin › Outreach engine, then per mailbox.", href: admin, action: "Open Outreach engine" });
  else if (s.warmup_domains < 2)
    steps.push({
      key: "warmup-partners",
      title: s.warmup_mailboxes ? "Warm-up has no partner yet." : "No mailbox is warming up.",
      body: "Warm-up writes only between your own mailboxes, so switch it on for mailboxes on at least two domains.",
      href: `/app/${slug}/outreach/mailboxes`,
      action: "Open Mailboxes",
    });
  const missingProviders = ["gmail", "outlook", "yahoo"].filter((p) => !s.placement_providers.includes(p));
  if (missingProviders.length)
    steps.push({
      key: "placement",
      title: s.placement_providers.length ? `Placement tests skip ${missingProviders.map((p) => PROVIDER[p]).join(" and ")}.` : "Placement tests need seed mailboxes.",
      body: `Add a ${missingProviders.map((p) => PROVIDER[p]).join(", ")} seed for placement tests in Admin › Outreach engine.`,
      href: admin,
      action: "Add seeds",
    });
  if (!s.dmarc_seed) steps.push({ key: "dmarc", title: "No mailbox receives DMARC reports.", body: "Add a seed with DMARC reports on, then point your DMARC record's rua= at it.", href: admin, action: "Add a seed" });
  return steps;
}

const AUTH_NAME = { spf: "SPF", dkim: "DKIM", dmarc: "DMARC" } as const;
const AUTH_DOT = { pass: "bg-leaf", warn: "bg-amber", fail: "bg-red", not_checked: "border border-line-3" } as const;
const AUTH_WORD = { pass: "passes", warn: "couldn't be checked", fail: "fails", not_checked: "not checked" } as const;

function AuthCell({ auth }: { auth: MailboxHealth["auth"] }) {
  return (
    <ul className="flex flex-wrap gap-x-3 gap-y-1">
      {auth.map((a) => (
        <li key={a.key} className="inline-flex items-center gap-1.5 text-meta">
          <span aria-hidden className={`size-2 rounded-full ${AUTH_DOT[a.status]}`} />
          {AUTH_NAME[a.key]}
          <span className="sr-only"> {AUTH_WORD[a.status]}</span>
        </li>
      ))}
    </ul>
  );
}

function BlocklistCell({ b }: { b: MailboxHealth["blocklist"] }) {
  if (b.status === "not_checked") return <span className="text-fg-2">Not checked</span>;
  if (b.status === "clear") return <Pill tone="good">Clear</Pill>;
  return (
    <div className="flex flex-col items-start gap-1">
      <Pill tone="bad">Listed</Pill>
      <span className="text-meta text-fg-2">{[...new Set(b.listedOn.map((x) => x.name))].join(", ")}</span>
    </div>
  );
}

function NextStep({ slug, mailbox, next }: { slug: string; mailbox: string; next: MailboxHealth["next"] }) {
  const href = next.kind === "sign_in" || next.kind === "warmup" ? `/app/${slug}/outreach/mailboxes?mailbox=${mailbox}` : null;
  return (
    <span>
      {next.text}{" "}
      {href ? (
        <Link className="text-sage underline-offset-2 hover:underline" href={href}>
          Open mailbox
        </Link>
      ) : null}
    </span>
  );
}
