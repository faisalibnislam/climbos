"use client";

import { useId, useMemo, useState } from "react";
import { AD_CURRENCIES } from "@climbos/ads";
import { addAdAccount, addConnectedAdAccount, changeBudget, disconnectAdConnection, refreshAdConnection, resumeCampaign, setSpendCap } from "@/app/ads-actions";
import type { FormState } from "@/app/actions";
import { FormMessage, useActionForm } from "@/components/action-form";
import { SubmitButton } from "@/components/submit-button";
import { SaveStatus, useAutosave } from "@/components/autosave";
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

/**
 * The monthly ad limit. It saves itself (DESIGN.md Settings and autosave):
 * the amount 600ms after typing stops or when you leave the field, the
 * currency as soon as you pick it.
 */
export function SpendLimitFields({ slug, cap, isOwner }: { slug: string; cap: { minor: number; currency: string } | null; isOwner: boolean }) {
  const amountId = useId();
  const [amount, setAmount] = useState(cap ? (cap.minor / 100).toFixed(2) : "");
  const [currency, setCurrency] = useState(cap?.currency ?? "GBP");
  const auto = useAutosave<string>({
    initial: cap ? `${(cap.minor / 100).toFixed(2)}|${cap.currency}` : "|GBP",
    delay: 600,
    validate: (v) => {
      const a = v.split("|")[0]!.trim();
      if (!a) return "Enter the most you'll spend on ads in a month.";
      return Number.isFinite(Number(a.replace(/[^0-9.]/g, ""))) && Number(a.replace(/[^0-9.]/g, "")) > 0 ? null : "Enter an amount, like 500.";
    },
    save: async (v) => {
      const [a, c] = v.split("|");
      const fd = new FormData();
      fd.set("slug", slug);
      fd.set("monthly_cap", a ?? "");
      fd.set("currency", c ?? "GBP");
      const res = await setSpendCap(undefined, fd);
      return res?.error ? { error: res.error } : { ok: true };
    },
  });
  const invalid = auto.state.status === "invalid" ? auto.state.message : null;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-2">
        <label htmlFor={amountId} className="text-ui font-medium text-fg">
          Most you&apos;ll spend on ads in a month
        </label>
        <SaveStatus state={auto.state} onRetry={() => void auto.retry()} />
      </div>
      <div className="flex flex-wrap gap-2">
        <input
          id={amountId}
          value={amount}
          inputMode="decimal"
          placeholder="500.00"
          aria-invalid={invalid ? true : undefined}
          onChange={(e) => {
            setAmount(e.target.value);
            auto.change(`${e.target.value}|${currency}`);
          }}
          onBlur={() => void auto.flush()}
          className={`${inputClass} w-40`}
        />
        <Select
          aria-label="Currency"
          className="w-28"
          value={currency}
          onValueChange={(c) => {
            setCurrency(c);
            void auto.commit(`${amount}|${c}`);
          }}
          options={CURRENCY_OPTIONS}
        />
      </div>
      {invalid ? (
        <span role="alert" className="text-meta text-red">
          {invalid}
        </span>
      ) : !isOwner ? (
        <span className="text-meta text-fg-2">Only the owner can raise the limit. You can lower it.</span>
      ) : null}
    </div>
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
      <FormMessage state={state} idle="Lowering applies at once. Raising either amount needs approval." />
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
      <p className="text-ui">
        <span className="font-medium">{choice.name}</span>
        <span className="text-fg-2">
          {" "}
          · {choice.id} · {choice.currency || "unknown currency"}
          {choice.via ? ` · through manager ${choice.via}` : ""}
        </span>
      </p>
      {choice.blocked ? (
        <p className="text-meta text-fg-2">{choice.blocked}</p>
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
