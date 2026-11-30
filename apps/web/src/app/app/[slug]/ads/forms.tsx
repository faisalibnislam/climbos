"use client";

import { useMemo, useState } from "react";
import { AD_CURRENCIES } from "@climbos/ads";
import { addAdAccount, addConnectedAdAccount, changeBudget, disconnectAdConnection, refreshAdConnection, resumeCampaign, setSpendCap } from "@/app/ads-actions";
import type { FormState } from "@/app/actions";
import { FormMessage, useActionForm } from "@/components/action-form";
import { SubmitButton } from "@/components/submit-button";
import { Field, inputClass, Select } from "@/components/ui";

const CURRENCY_OPTIONS = AD_CURRENCIES.map((c) => ({ value: c, label: c }));

export function AdAccountForm({ slug }: { slug: string }) {
  const { state, form } = useActionForm<FormState>(addAdAccount);
  const [platform, setPlatform] = useState<"meta" | "google">("meta");
  return (
    <form {...form} className="flex flex-col gap-3">
      <input type="hidden" name="slug" value={slug} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Platform">
          <Select
            name="platform"
            value={platform}
            onValueChange={(v) => setPlatform(v as "meta" | "google")}
            options={[
              { value: "meta", label: "Meta (Facebook and Instagram)" },
              { value: "google", label: "Google Ads" },
            ]}
          />
        </Field>
        <Field label="Name" hint="So you can tell accounts apart.">
          <input name="name" className={inputClass} maxLength={120} placeholder="Main ad account" />
        </Field>
        <Field label={platform === "google" ? "Customer id" : "Ad account id"} hint={platform === "google" ? "10 digits, top right in Google Ads." : "In Ads Manager, the number after act_."}>
          <input name="external_account_id" className={inputClass} required inputMode="numeric" placeholder={platform === "google" ? "123-456-7890" : "1234567890"} />
        </Field>
        <Field label="Currency" hint="Must match what the account bills in.">
          <Select name="currency" defaultValue="GBP" options={CURRENCY_OPTIONS} />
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
        <SubmitButton variant="secondary">Add ad account</SubmitButton>
        <FormMessage state={state} />
      </div>
    </form>
  );
}

export function SpendCapForm({ slug, cap, isOwner }: { slug: string; cap: { minor: number; currency: string } | null; isOwner: boolean }) {
  const { state, form } = useActionForm<FormState>(setSpendCap);
  return (
    <form {...form} className="flex flex-col gap-3">
      <input type="hidden" name="slug" value={slug} />
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Most you'll spend on ads in a month">
          <input name="monthly_cap" className={`${inputClass} max-w-40`} inputMode="decimal" defaultValue={cap ? (cap.minor / 100).toFixed(2) : ""} placeholder="500.00" required />
        </Field>
        <Field label="Currency">
          <Select name="currency" className="w-28" defaultValue={cap?.currency ?? "GBP"} options={CURRENCY_OPTIONS} />
        </Field>
        <SubmitButton variant="secondary">Save cap</SubmitButton>
      </div>
      <FormMessage state={state} idle={isOwner ? "climbOS pauses campaigns before this month's spend can pass it." : "Only the owner can set or raise the cap; you can lower it."} />
    </form>
  );
}

export function BudgetForm({ slug, id, currency, daily, cap }: { slug: string; id: string; currency: string; daily: number; cap: number }) {
  const { state, form } = useActionForm<FormState>(changeBudget);
  return (
    <form {...form} className="flex flex-col gap-2">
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
        <SubmitButton variant="secondary">Change budget</SubmitButton>
      </div>
      <FormMessage state={state} idle="Lowering applies at once. Raising either amount needs the owner's approval." />
    </form>
  );
}

export function ResumeForm({ slug, id }: { slug: string; id: string }) {
  const { state, form } = useActionForm<FormState>(resumeCampaign);
  return (
    <form {...form} className="flex items-center gap-3">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="id" value={id} />
      <SubmitButton variant="secondary">Resume</SubmitButton>
      <FormMessage state={state} />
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
  const { state, form } = useActionForm<FormState>(addConnectedAdAccount);
  return (
    <form {...form} className="flex flex-col gap-2 py-3">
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
                <Select
                  name="page_id"
                  required
                  defaultValue={pages.length === 1 ? pages[0]!.id : ""}
                  placeholder={pages.length ? "Pick a Page" : "No Pages found"}
                  options={pages.map((p) => ({ value: p.id, label: p.name }))}
                />
              </Field>
              <Field label="Meta pixel" hint="Needed for lead and sales goals.">
                <Select
                  name="pixel_id"
                  defaultValue=""
                  options={[{ value: "", label: "None" }, ...(choice.pixels ?? []).map((p) => ({ value: p.id, label: p.name || p.id }))]}
                />
              </Field>
              <Field label="Instagram account" hint="To run on Instagram as that account.">
                <Select
                  name="instagram_user_id"
                  defaultValue=""
                  options={[{ value: "", label: "None" }, ...(choice.instagramAccounts ?? []).map((a) => ({ value: a.id, label: a.username ? `@${a.username}` : a.id }))]}
                />
              </Field>
            </div>
          ) : null}
          <div className="flex items-center gap-3">
            <SubmitButton variant="secondary" size="sm">{choice.added ? "Update and link" : "Add this account"}</SubmitButton>
            <FormMessage state={state} idle={choice.added ? "Already added; saving links it to this connection." : undefined} />
          </div>
        </>
      )}
    </form>
  );
}

export function ConnectionActions({ slug, id, label }: { slug: string; id: string; label: string }) {
  const refresh = useActionForm<FormState>(refreshAdConnection);
  const confirmDisconnect = useMemo(
    () => ({
      title: `Disconnect ${label}?`,
      body: "Its ad accounts stay listed, but nothing can launch until you connect again.",
      confirmLabel: "Disconnect",
      destructive: true,
    }),
    [label],
  );
  const { state, form } = useActionForm<FormState>(disconnectAdConnection, { confirm: confirmDisconnect });
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <form {...refresh.form}>
          <input type="hidden" name="slug" value={slug} />
          <input type="hidden" name="id" value={id} />
          <SubmitButton variant="secondary" size="sm">Refresh list</SubmitButton>
        </form>
        <form {...form}>
          <input type="hidden" name="slug" value={slug} />
          <input type="hidden" name="id" value={id} />
          <SubmitButton variant="secondary" size="sm">Disconnect</SubmitButton>
        </form>
      </div>
      <FormMessage state={state?.error || state?.ok ? state : refresh.state} />
    </div>
  );
}
