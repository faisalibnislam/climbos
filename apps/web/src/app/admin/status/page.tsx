import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { connection } from "next/server";
import { DataTable, PageBody, PageHeader, PageSkeleton, Pill, Section, Stat, StatGrid, type Column } from "@/components/ui";
import { listSecrets } from "@/lib/admin";
import { evaluate, INTEGRATIONS, type CheckResult, type IntegrationCheck } from "@/lib/platform-status";
import { PROVIDER_POWERS, providerLabel, providerName } from "../constants";
import { num } from "../format";

export const metadata: Metadata = { title: "Platform status" };

const TONE = { ok: "good", partial: "warn", missing: "bad" } as const;
const LABEL = { ok: "Set up", partial: "Partly set", missing: "Not set" } as const;
const KEY_PROVIDERS = ["anthropic", "openai", "google_ai", "resend", "pagespeed"];

type DataRow = (typeof PROVIDER_POWERS)[number] & { keys: number; envSet: boolean; fallbackSet: boolean };

const dataColumns: Column<DataRow>[] = [
  {
    key: "what",
    header: "Provider",
    cell: (r) => (
      <span className="flex min-w-0 max-w-[72ch] flex-col gap-0.5 whitespace-normal">
        <span className="font-medium">{providerName(r.provider)}</span>
        <span className="text-meta font-normal text-fg-2">{r.powers}</span>
      </span>
    ),
  },
  {
    key: "state",
    header: "Status",
    width: "w-36",
    cell: (r) =>
      r.keys ? (
        <Pill tone="good">{`${r.keys} key on`}</Pill>
      ) : r.envSet ? (
        <Pill tone="good">From the environment</Pill>
      ) : r.fallbackSet && r.fallback ? (
        <Pill tone="good">{r.fallback.label}</Pill>
      ) : (
        <Pill tone="neutral">Not set</Pill>
      ),
  },
];

type Row = IntegrationCheck & { result: CheckResult };

const columns: Column<Row>[] = [
  {
    key: "what",
    header: "Integration",
    cell: (c) => (
      <span className="flex min-w-0 max-w-[72ch] flex-col gap-0.5 whitespace-normal">
        <span className="font-medium">{c.label}</span>
        <span className="text-meta font-normal text-fg-2">{c.powers}</span>
        {c.result.state !== "ok" ? (
          <span className="text-meta font-normal text-fg-2">
            Missing <code className="font-mono text-code">{c.result.missing.join(", ")}</code>. Customers: {c.whenMissing}
          </span>
        ) : null}
        {c.result.optionalSet.length ? (
          <span className="text-meta font-normal text-fg-2">
            Also set: <code className="font-mono text-code">{c.result.optionalSet.join(", ")}</code>
          </span>
        ) : null}
      </span>
    ),
  },
  { key: "state", header: "Status", width: "w-32", cell: (c) => <Pill tone={TONE[c.result.state]}>{LABEL[c.result.state]}</Pill> },
];

export default function PlatformStatus() {
  return (
    <>
      <PageHeader title="Platform status" description="What this deployment has set up. Only presence is checked; values never show." />
      <Suspense fallback={<PageSkeleton tiles={2} rows={6} />}>
        <StatusContent />
      </Suspense>
    </>
  );
}

async function StatusContent() {
  // Reads this deployment's environment at request time; only presence is checked.
  await connection();
  // A failure throws to admin/error.tsx.
  const secrets = await listSecrets();
  const activeKeys = new Map<string, number>();
  for (const s of secrets) if (s.active) activeKeys.set(s.provider, (activeKeys.get(s.provider) ?? 0) + 1);
  const results = INTEGRATIONS.map((g) => ({ ...g, checks: g.checks.map((c) => ({ ...c, result: evaluate(c) })) }));
  const all = results.flatMap((g) => g.checks);
  const ok = all.filter((c) => c.result.state === "ok").length;
  const aiIncluded = activeKeys.has("anthropic") || activeKeys.has("openai") || all.find((c) => c.id === "ai_gateway")?.result.state === "ok";

  return (
    <PageBody width="dashboard">
      <StatGrid count={2}>
        <Stat label="Integrations set up" value={`${num(ok)} of ${num(all.length)}`} />
        <Stat label="Active platform keys" value={num([...activeKeys.values()].reduce((a, b) => a + b, 0))} href="/admin/keys" />
      </StatGrid>

      <Section
        title="Platform API keys"
        description={aiIncluded ? "Included AI is on." : "Included AI is off: customers see that AI is coming soon."}
        actions={
          <Link href="/admin/keys" className="text-meta text-sage hover:underline">
            Manage keys
          </Link>
        }
        card
      >
        <ul className="flex flex-wrap gap-1.5">
          {KEY_PROVIDERS.map((p) => (
            <li key={p}>
              <Pill tone={activeKeys.has(p) ? "good" : "neutral"}>
                {providerLabel(p)}: {activeKeys.has(p) ? `${activeKeys.get(p)} on` : "none"}
              </Pill>
            </li>
          ))}
        </ul>
      </Section>

      <Section title="Data providers" description="Keys under API keys come first; the environment is the fallback. Web search tries Serper, then Brave Search, then DataForSEO.">
        <DataTable
          dense
          caption="Data providers"
          columns={dataColumns}
          rows={PROVIDER_POWERS.map((p) => ({
            ...p,
            keys: activeKeys.get(p.provider) ?? 0,
            envSet: p.env.every((n) => Boolean(process.env[n]?.trim())),
            fallbackSet: !!p.fallback && ((activeKeys.get(p.fallback.provider) ?? 0) > 0 || p.fallback.env.every((n) => Boolean(process.env[n]?.trim()))),
          }))}
          rowKey={(r) => r.provider}
        />
      </Section>

      {results.map((g) => (
        <Section key={g.label} title={g.label}>
          <DataTable dense caption={g.label} columns={columns} rows={g.checks} rowKey={(c) => c.id} />
        </Section>
      ))}
    </PageBody>
  );
}
