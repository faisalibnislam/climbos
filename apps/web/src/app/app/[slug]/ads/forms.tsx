"use client";

import { useActionState, useState } from "react";
import { AD_CURRENCIES } from "@climbos/ads";
import { addAdAccount, addConnectedAdAccount, changeBudget, disconnectAdConnection, refreshAdConnection, resumeCampaign, setSpendCap } from "@/app/ads-actions";
import type { FormState } from "@/app/actions";
import { Button, Field, inputClass } from "@/components/ui";

function Status({ state, idle }: { state: FormState; idle?: string }) {
  return (
    <p className="text-xs text-fg-3">
      {state?.error ? <span role="alert" className="text-red">{state.error}</span> : state?.ok ? <span className="text-sage">{state.ok}</span> : idle}
    </p>
  );
}

export function AdAccountForm({ slug }: { slug: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(addAdAccount, undefined);
  const [platform, setPlatform] = useState<"meta" | "google">("meta");
  return (
    <form action={action} className="flex flex-col gap-3">
      <input type="hidden" name="slug" value={slug} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Platform">
          <select name="platform" className={inputClass} value={platform} onChange={(e) => setPlatform(e.target.value as "meta" | "google")}>
            <option value="meta">Meta (Facebook and Instagram)</option>
            <option value="google">Google Ads</option>
          </select>
        </Field>
        <Field label="Name" hint="So you can tell accounts apart.">
          <input name="name" className={inputClass} maxLength={120} placeholder="Main ad account" />
        </Field>
        <Field label={platform === "google" ? "Customer id" : "Ad account id"} hint={platform === "google" ? "10 digits, top right in Google Ads." : "In Ads Manager, the number after act_."}>
          <input name="external_account_id" className={inputClass} required inputMode="numeric" placeholder={platform === "google" ? "123-456-7890" : "1234567890"} />
        </Field>
        <Field label="Currency" hint="Must match what the account bills in.">
          <select name="currency" className={inputClass} defaultValue="GBP">
            {AD_CURRENCIES.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
        </Field>
        {platform === "meta" ? (
          <>
            <Field label="Facebook Page id" hint="The Page your ads run as.">
              <input name="page_id" className={inputClass} required inputMode="numeric" />
            </Field>
            <Field label="Meta pixel id" hint="Needed for lead and sales goals.">
              <input name="pixel_id" className={inputClass} inputMode="numeric" />
            </Field>
          </>
        ) : (
          <Field label="Manager account id" hint="Only if you reach this account through a manager account.">
            <input name="login_customer_id" className={inputClass} inputMode="numeric" />
          </Field>
        )}
      </div>
      <div className="flex items-center gap-3">
        <Button type="submit" variant="secondary" disabled={pending}>Add ad account</Button>
        <Status state={state} />
      </div>
    </form>
  );
}

export function SpendCapForm({ slug, cap, isOwner }: { slug: string; cap: { minor: number; currency: string } | null; isOwner: boolean }) {
  const [state, action, pending] = useActionState<FormState, FormData>(setSpendCap, undefined);
  return (
    <form action={action} className="flex flex-col gap-3">
      <input type="hidden" name="slug" value={slug} />
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Most you'll spend on ads in a month">
          <input name="monthly_cap" className={`${inputClass} max-w-40`} inputMode="decimal" defaultValue={cap ? (cap.minor / 100).toFixed(2) : ""} placeholder="500.00" required />
        </Field>
        <Field label="Currency">
          <select name="currency" className={`${inputClass} max-w-28`} defaultValue={cap?.currency ?? "GBP"}>
            {AD_CURRENCIES.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
        </Field>
        <Button type="submit" variant="secondary" disabled={pending}>Save cap</Button>
      </div>
      <Status state={state} idle={isOwner ? "climbOS pauses campaigns before this month's spend can pass it." : "Only the owner can set or raise the cap; you can lower it."} />
    </form>
  );
}

export function BudgetForm({ slug, id, currency, daily, cap }: { slug: string; id: string; currency: string; daily: number; cap: number }) {
  const [state, action, pending] = useActionState<FormState, FormData>(changeBudget, undefined);
  return (
    <form action={action} className="flex flex-col gap-2">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="currency" value={currency} />
      <div className="flex flex-wrap items-end gap-3">
        <Field label={`Daily (${currency})`}>
          <input name="daily" className={`${inputClass} max-w-32`} inputMode="decimal" defaultValue={(daily / 100).toFixed(2)} />
        </Field>
        <Field label={`Total cap (${currency})`}>
          <input name="cap" className={`${inputClass} max-w-32`} inputMode="decimal" defaultValue={(cap / 100).toFixed(2)} />
        </Field>
        <Button type="submit" variant="secondary" disabled={pending}>Change budget</Button>
      </div>
      <Status state={state} idle="Lowering applies at once. Raising either amount needs the owner's approval." />
    </form>
  );
}

export function ResumeForm({ slug, id }: { slug: string; id: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(resumeCampaign, undefined);
  return (
    <form action={action} className="flex items-center gap-3">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="id" value={id} />
      <Button type="submit" variant="secondary" disabled={pending}>Resume</Button>
      <Status state={state} />
    </form>
  );
}

export type ConnectedChoice = {
  id: string;
  name: string;
  currency: string;
  /** Why it can't be added, if it can't. */
  blocked?: string;
  added?: boolean;
  pixels?: { id: string; name: string }[];
  instagramAccounts?: { id: string; username: string }[];
  via?: string;
};

/** Adds one account a connection can reach; Meta also needs the Page (and optionally pixel and Instagram account). */
export function ConnectedAccountForm({
  slug,
  connectionId,
  platform,
  choice,
  pages,
}: {
  slug: string;
  connectionId: string;
  platform: "meta" | "google";
  choice: ConnectedChoice;
  pages: { id: string; name: string }[];
}) {
  const [state, action, pending] = useActionState<FormState, FormData>(addConnectedAdAccount, undefined);
  return (
    <form action={action} className="flex flex-col gap-2 py-3">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="connection_id" value={connectionId} />
      <input type="hidden" name="external_account_id" value={choice.id} />
      <p className="text-[13px]">
        <span className="font-medium">{choice.name}</span>
        <span className="text-fg-3">
          {" "}
          · {choice.id} · {choice.currency || "unknown currency"}
          {choice.via ? ` · through manager ${choice.via}` : ""}
        </span>
      </p>
      {choice.blocked ? (
        <p className="text-xs text-fg-3">{choice.blocked}</p>
      ) : (
        <>
          {platform === "meta" ? (
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Facebook Page" hint="The Page the ads run as.">
                <select name="page_id" className={inputClass} required defaultValue={pages.length === 1 ? pages[0]!.id : ""}>
                  <option value="" disabled>
                    {pages.length ? "Pick a Page" : "No Pages found"}
                  </option>
                  {pages.map((p) => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
              </Field>
              <Field label="Meta pixel" hint="Needed for lead and sales goals.">
                <select name="pixel_id" className={inputClass} defaultValue="">
                  <option value="">None</option>
                  {(choice.pixels ?? []).map((p) => (
                    <option key={p.id} value={p.id}>{p.name || p.id}</option>
                  ))}
                </select>
              </Field>
              <Field label="Instagram account" hint="To run on Instagram as that account.">
                <select name="instagram_user_id" className={inputClass} defaultValue="">
                  <option value="">None</option>
                  {(choice.instagramAccounts ?? []).map((a) => (
                    <option key={a.id} value={a.id}>{a.username ? `@${a.username}` : a.id}</option>
                  ))}
                </select>
              </Field>
            </div>
          ) : null}
          <div className="flex items-center gap-3">
            <Button type="submit" variant="secondary" size="sm" disabled={pending}>{choice.added ? "Update and link" : "Add this account"}</Button>
            <Status state={state} idle={choice.added ? "Already added; saving links it to this connection." : undefined} />
          </div>
        </>
      )}
    </form>
  );
}

export function ConnectionActions({ slug, id, label }: { slug: string; id: string; label: string }) {
  const [refreshState, refreshAction, refreshing] = useActionState<FormState, FormData>(refreshAdConnection, undefined);
  const [state, action, pending] = useActionState<FormState, FormData>(disconnectAdConnection, undefined);
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <form action={refreshAction}>
          <input type="hidden" name="slug" value={slug} />
          <input type="hidden" name="id" value={id} />
          <Button type="submit" variant="secondary" size="sm" disabled={refreshing}>Refresh list</Button>
        </form>
        <form
          action={action}
          onSubmit={(e) => {
            if (!window.confirm(`Disconnect ${label}? Its ad accounts stay listed, but nothing can launch until you connect again.`)) e.preventDefault();
          }}
        >
          <input type="hidden" name="slug" value={slug} />
          <input type="hidden" name="id" value={id} />
          <Button type="submit" variant="secondary" size="sm" disabled={pending}>Disconnect</Button>
        </form>
      </div>
      <Status state={state?.error || state?.ok ? state : refreshState} />
    </div>
  );
}
