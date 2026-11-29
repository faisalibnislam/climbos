import type { Metadata } from "next";
import { Suspense } from "react";
import { Card, Field, Pill, inputClass } from "@/components/ui";
import { getWorkspaceSetup } from "@/lib/admin";
import { DEFAULT_DAILY_CAP, isOwnKeyProvider, OWN_KEY_PROVIDERS, type OwnKeyProvider } from "@/lib/ai-features";
import { removeWorkspaceAiKey, saveWorkspaceAiKey, setWorkspaceAiCap } from "@/app/admin-setup-actions";
import { num, when } from "../../../format";
import { isOwner } from "../../../gate";
import { LoadError, PageSkeleton, Stat } from "../../../shell";
import { SetupForm } from "../../../setup-form";

export const metadata: Metadata = { title: "AI" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default function WorkspaceAi({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <AiContent params={params} />
    </Suspense>
  );
}

async function AiContent({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) return <LoadError message="Workspace not found." />;
  let setup;
  try {
    setup = await getWorkspaceSetup(id);
  } catch (e) {
    return <LoadError message={(e as Error).message} />;
  }
  const owner = await isOwner();
  const { ai } = setup;
  const own = ai.own_key && isOwnKeyProvider(ai.own_key.provider) ? { ...ai.own_key, provider: ai.own_key.provider as OwnKeyProvider } : null;

  return (
    <div className="grid items-start gap-6 p-6 lg:grid-cols-[1fr_340px]">
      <div className="flex min-w-0 flex-col gap-4">
        <div className="grid gap-3 sm:grid-cols-3">
          <Stat label="Used today (UTC)" value={num(ai.used_today)} note="Credits' worth, own-key runs included" />
          <Stat label="Daily limit" value={num(ai.cap)} note={ai.daily_credit_cap === null ? "Default" : "Set by staff"} />
          <Stat label="Runs on" value={own ? "Own key" : "Included"} note={own ? `${OWN_KEY_PROVIDERS[own.provider].label} ····${own.last4 ?? ""}` : "Paid with credits"} />
        </div>

        <Card className="flex flex-col gap-3 p-4">
          <div>
            <p className="text-[13px] font-medium">Daily AI limit</p>
            <p className="text-xs text-fg-3">
              Credits&apos; worth of AI the workspace may use each UTC day, including runs on its own key. Leave empty for the default ({DEFAULT_DAILY_CAP}); 0 turns AI off.
              Customers can&apos;t change this.
            </p>
          </div>
          <SetupForm action={setWorkspaceAiCap} variant="secondary" size="sm" submit="Save limit" pending="Saving…">
            <input type="hidden" name="ws" value={id} />
            <Field label="Credits a day">
              <input name="cap" inputMode="numeric" defaultValue={ai.daily_credit_cap === null ? "" : String(ai.daily_credit_cap)} placeholder={String(DEFAULT_DAILY_CAP)} className={`${inputClass} max-w-40`} />
            </Field>
          </SetupForm>
        </Card>
      </div>

      <Card className="flex flex-col gap-3 p-4">
        <div>
          <p className="text-[13px] font-medium">Own AI key</p>
          <p className="text-xs text-fg-3">
            Optional. With the customer&apos;s own Anthropic or OpenAI key, their AI runs are billed by that provider instead of using credits. The key is checked with one free
            request, stored encrypted and never shown again.
          </p>
        </div>
        {own ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line p-3">
            <p className="text-[13px]">
              {OWN_KEY_PROVIDERS[own.provider].label} <span className="font-mono text-xs text-fg-3">····{own.last4}</span>
              <span className="block text-xs text-fg-3">Saved {when(own.updated_at)}</span>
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
              <select name="provider" defaultValue={own?.provider ?? "ai_anthropic"} className={inputClass}>
                {(Object.keys(OWN_KEY_PROVIDERS) as OwnKeyProvider[]).map((p) => (
                  <option key={p} value={p}>{OWN_KEY_PROVIDERS[p].label}</option>
                ))}
              </select>
            </Field>
            <Field label="API key">
              <input name="key" type="password" required autoComplete="off" spellCheck={false} placeholder="sk-…" className={inputClass} />
            </Field>
          </SetupForm>
        ) : (
          <p className="text-xs text-fg-3">Only platform owners can save a key.</p>
        )}
      </Card>
    </div>
  );
}
