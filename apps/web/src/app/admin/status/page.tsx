import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { connection } from "next/server";
import { Card, Pill } from "@/components/ui";
import { listSecrets } from "@/lib/admin";
import { evaluate, INTEGRATIONS } from "@/lib/platform-status";
import { providerLabel } from "../constants";
import { LoadError, PageHeader, PageSkeleton } from "../shell";

export const metadata: Metadata = { title: "Platform status" };

const TONE = { ok: "good", partial: "warn", missing: "bad" } as const;
const LABEL = { ok: "Configured", partial: "Partly set", missing: "Not set" } as const;

export default function PlatformStatus() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <StatusContent />
    </Suspense>
  );
}

async function StatusContent() {
  // Reads this deployment's environment at request time; only presence is checked.
  await connection();
  let secrets;
  try {
    secrets = await listSecrets();
  } catch (e) {
    return <LoadError message={(e as Error).message} />;
  }
  const activeKeys = new Map<string, number>();
  for (const s of secrets) if (s.active) activeKeys.set(s.provider, (activeKeys.get(s.provider) ?? 0) + 1);
  const results = INTEGRATIONS.map((g) => ({ ...g, checks: g.checks.map((c) => ({ ...c, result: evaluate(c) })) }));
  const all = results.flatMap((g) => g.checks);
  const ok = all.filter((c) => c.result.state === "ok").length;
  const aiIncluded = activeKeys.has("anthropic") || activeKeys.has("openai") || all.find((c) => c.id === "ai_gateway")?.result.state === "ok";

  return (
    <>
      <PageHeader
        title="Platform status"
        subtitle={`${ok} of ${all.length} integrations configured on this deployment. Only whether each setting is present is checked; values are never shown.`}
      />
      <div className="flex flex-col gap-6 p-6">
        <Card className="flex flex-col gap-2 p-4">
          <p className="text-[13px] font-medium">Platform API keys</p>
          <p className="text-xs text-fg-3">
            Saved under <Link href="/admin/keys" className="underline underline-offset-2 hover:text-fg">API keys</Link>, encrypted. Included AI is{" "}
            {aiIncluded ? "on" : "off: customers see that AI is coming soon"}.
          </p>
          <div className="flex flex-wrap gap-1.5">
            {["anthropic", "openai", "google_ai", "resend", "pagespeed", "dataforseo", "bettercontact"].map((p) => (
              <Pill key={p} tone={activeKeys.has(p) ? "good" : "neutral"}>
                {providerLabel(p)}: {activeKeys.has(p) ? `${activeKeys.get(p)} active` : "none"}
              </Pill>
            ))}
          </div>
        </Card>

        {results.map((g) => (
          <section key={g.label} className="flex flex-col gap-2">
            <h2 className="text-[13px] font-medium text-fg-2">{g.label}</h2>
            <Card className="overflow-hidden">
              <ul>
                {g.checks.map((c) => (
                  <li key={c.id} className="flex flex-col gap-1 border-b border-line px-4 py-3 last:border-0 hover:bg-hover sm:flex-row sm:items-start sm:gap-4">
                    <div className="min-w-0 flex-1">
                      <p className="text-[13px] font-medium">{c.label}</p>
                      <p className="text-xs text-fg-3">{c.powers}</p>
                      {c.result.state !== "ok" ? (
                        <p className="mt-1 text-xs text-fg-2">
                          Missing: <span className="font-mono">{c.result.missing.join(", ")}</span>. Customers: {c.whenMissing}
                        </p>
                      ) : null}
                      {c.result.optionalSet.length ? <p className="mt-1 text-xs text-fg-3">Also set: <span className="font-mono">{c.result.optionalSet.join(", ")}</span></p> : null}
                    </div>
                    <div className="shrink-0">
                      <Pill tone={TONE[c.result.state]}>{LABEL[c.result.state]}</Pill>
                    </div>
                  </li>
                ))}
              </ul>
            </Card>
          </section>
        ))}
      </div>
    </>
  );
}
