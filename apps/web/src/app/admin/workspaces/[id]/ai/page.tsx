import type { Metadata } from "next";
import { Suspense } from "react";
import { Card, Field, NumberInput, PageSkeleton, Pill, Select, Stat, StatGrid, inputClass } from "@/components/ui";
import { getWorkspaceSetup } from "@/lib/admin";
import { DEFAULT_DAILY_CAP, isOwnKeyProvider, OWN_KEY_PROVIDERS, type OwnKeyProvider } from "@/lib/ai-features";
import { removeWorkspaceAiKey, saveWorkspaceAiKey, setWorkspaceAiCap } from "@/app/admin-setup-actions";
import { num, when } from "../../../format";
import { isOwner } from "../../../gate";
import { orNotFound, workspaceId } from "../../../shell";
import { SetupForm } from "../../../setup-form";

export const metadata: Metadata = { title: "AI" };


export default function WorkspaceAi({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton tiles={0} rows={4} />}>
      <AiContent params={params} />
    </Suspense>
  );
}

async function AiContent({ params }: { params: Promise<{ id: string }> }) {
  const id = workspaceId((await params).id);
  // Not found shows the not-found page; any other failure throws to admin/error.tsx.
  const setup = await orNotFound(getWorkspaceSetup(id));
  const owner = await isOwner();
  const { ai } = setup;
  const own = ai.own_key && isOwnKeyProvider(ai.own_key.provider) ? { ...ai.own_key, provider: ai.own_key.provider as OwnKeyProvider } : null;

  return (
    <div className="grid items-start gap-section p-gutter lg:grid-cols-[minmax(0,1fr)_320px]">
      <div className="flex min-w-0 flex-col gap-4">
        <StatGrid count={2}>
          <Stat label="AI used today (UTC)" value={num(ai.used_today)} delta={{ label: own ? "On their own key" : "Paid with credits", tone: "neutral" }} />
          <Stat label="Daily limit" value={num(ai.cap)} delta={{ label: ai.daily_credit_cap === null ? "Default" : "Set by staff", tone: "neutral" }} />
        </StatGrid>

        <Card className="flex flex-col gap-3 p-4">
          <div>
            <h2 className="text-section-title">Daily AI limit</h2>
            <p className="text-meta text-fg-2">Credits&apos; worth of AI a day (UTC), own-key runs included. Customers can&apos;t change it.</p>
          </div>
          <SetupForm action={setWorkspaceAiCap} variant="secondary" size="sm" submit="Save limit" pending="Saving…">
            <input type="hidden" name="ws" value={id} />
            <Field label="Credits a day" hint={`Empty for the default (${DEFAULT_DAILY_CAP}). 0 turns AI off.`}>
              <NumberInput name="cap" min={0} defaultValue={ai.daily_credit_cap} placeholder={String(DEFAULT_DAILY_CAP)} className="max-w-40" />
            </Field>
          </SetupForm>
        </Card>
      </div>

      <Card className="flex flex-col gap-3 p-4">
        <div>
          <h2 className="text-section-title">Own AI key</h2>
          <p className="text-meta text-fg-2">Optional. Their AI runs are billed by their provider instead of using credits.</p>
        </div>
        {own ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-chip bg-surface-2 p-3">
            <p className="text-ui">
              {OWN_KEY_PROVIDERS[own.provider].label} <span className="font-mono text-meta text-fg-2">····{own.last4}</span>
              <span className="block text-meta text-fg-2">Saved {when(own.updated_at)}</span>
            </p>
            {own.status !== "connected" ? <Pill tone="bad">{own.status}</Pill> : null}
            <SetupForm action={removeWorkspaceAiKey} inline size="sm" variant="secondary" submit="Remove" pending="Removing…" confirm="Remove the customer's own AI key? AI goes back to using included credits.">
              <input type="hidden" name="ws" value={id} />
            </SetupForm>
          </div>
        ) : null}
        {owner ? (
          <SetupForm action={saveWorkspaceAiKey} size="sm" submit={own ? "Replace key" : "Save key"} pending="Checking…">
            <input type="hidden" name="ws" value={id} />
            <Field label="Provider">
              <Select
                name="provider"
                defaultValue={own?.provider ?? "ai_anthropic"}
                options={(Object.keys(OWN_KEY_PROVIDERS) as OwnKeyProvider[]).map((p) => ({ value: p, label: OWN_KEY_PROVIDERS[p].label }))}
              />
            </Field>
            <Field label="API key" hint="Checked with one free request, stored encrypted, never shown again.">
              <input name="key" type="password" required autoComplete="off" spellCheck={false} placeholder="sk-…" className={inputClass} />
            </Field>
          </SetupForm>
        ) : (
          <p className="text-meta text-fg-2">Only an Owner or Admin can save a key.</p>
        )}
      </Card>
    </div>
  );
}
