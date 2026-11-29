"use client";

import { useActionState, useState } from "react";
import { connectCommerce, disconnectCommerce, syncCommerce } from "@/app/money-actions";
import type { FormState } from "@/app/actions";
import { Button, Field, inputClass } from "@/components/ui";

const PROVIDERS = [
  { id: "shopify", label: "Shopify" },
  { id: "woocommerce", label: "WooCommerce" },
  { id: "stripe", label: "Stripe" },
] as const;

const HELP: Record<(typeof PROVIDERS)[number]["id"], string> = {
  shopify:
    "In Shopify admin: Settings › Apps and sales channels › Develop apps › Create an app. Give it read_orders, read_all_orders, read_products, read_inventory and read_customers, install it, then copy the Admin API access token.",
  woocommerce: "In WordPress: WooCommerce › Settings › Advanced › REST API › Add key, with Read permission. Copy the consumer key and secret.",
  stripe: "In Stripe: Developers › API keys › Create restricted key, with Read access to Charges, Invoices, Products, Prices and Customers.",
};

export function ConnectForm({ slug, open: startOpen }: { slug: string; open: boolean }) {
  const [provider, setProvider] = useState<(typeof PROVIDERS)[number]["id"]>("shopify");
  const [show, setShow] = useState(startOpen);
  const [state, action, pending] = useActionState<FormState, FormData>(connectCommerce, undefined);

  if (!show) {
    return (
      <Button variant="secondary" onClick={() => setShow(true)}>
        Connect another source
      </Button>
    );
  }

  return (
    <form action={action} className="flex flex-col gap-4">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="provider" value={provider} />
      <div role="tablist" aria-label="Source" className="flex w-fit gap-0.5 rounded-md border border-line-2 bg-surface-2 p-0.5">
        {PROVIDERS.map((p) => (
          <button
            key={p.id}
            type="button"
            role="tab"
            aria-selected={provider === p.id}
            onClick={() => setProvider(p.id)}
            className={`h-7 rounded-[5px] px-3 text-[13px] font-medium ${provider === p.id ? "bg-surface text-fg shadow-xs" : "text-fg-2 hover:bg-hover hover:text-fg"}`}
          >
            {p.label}
          </button>
        ))}
      </div>
      <p className="max-w-2xl text-xs text-fg-3">{HELP[provider]}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        {provider === "shopify" ? (
          <>
            <Field label="Store address">
              <input name="shop" required placeholder="yourstore.myshopify.com" autoComplete="off" className={inputClass} />
            </Field>
            <Field label="Admin API access token" hint="Stored encrypted. You won't see it again.">
              <input name="accessToken" type="password" required placeholder="shpat_…" autoComplete="off" className={inputClass} />
            </Field>
          </>
        ) : provider === "woocommerce" ? (
          <>
            <Field label="Store address">
              <input name="siteUrl" type="url" required placeholder="https://yourstore.com" autoComplete="off" className={inputClass} />
            </Field>
            <span className="hidden sm:block" />
            <Field label="Consumer key">
              <input name="consumerKey" type="password" required placeholder="ck_…" autoComplete="off" className={inputClass} />
            </Field>
            <Field label="Consumer secret" hint="Stored encrypted. You won't see them again.">
              <input name="consumerSecret" type="password" required placeholder="cs_…" autoComplete="off" className={inputClass} />
            </Field>
          </>
        ) : (
          <Field label="Restricted key" hint="Read-only keys only. Stored encrypted. You won't see it again.">
            <input name="secretKey" type="password" required placeholder="rk_live_…" autoComplete="off" className={inputClass} />
          </Field>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={pending}>{pending ? "Checking…" : `Connect ${PROVIDERS.find((p) => p.id === provider)!.label}`}</Button>
        {!startOpen ? (
          <Button type="button" variant="ghost" onClick={() => setShow(false)}>Cancel</Button>
        ) : null}
        <span className="text-xs text-fg-3">Read-only. Climbos never changes anything in your store.</span>
      </div>
      {state?.error ? <p role="alert" className="text-xs text-red">{state.error}</p> : null}
      {state?.ok ? <p className="text-xs text-sage">{state.ok}</p> : null}
    </form>
  );
}

export function SyncControls({ slug, id }: { slug: string; id: string }) {
  const [synced, sync, syncing] = useActionState<FormState, FormData>(syncCommerce, undefined);
  const [removed, remove, removing] = useActionState<FormState, FormData>(disconnectCommerce, undefined);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <form action={sync}>
        <input type="hidden" name="slug" value={slug} />
        <input type="hidden" name="id" value={id} />
        <Button type="submit" disabled={syncing}>{syncing ? "Syncing… this can take a few minutes" : "Sync last 12 months"}</Button>
      </form>
      <form
        action={remove}
        onSubmit={(e) => {
          if (!confirm("Disconnect this source? Its key is deleted. Numbers already synced stay.")) e.preventDefault();
        }}
      >
        <input type="hidden" name="slug" value={slug} />
        <input type="hidden" name="id" value={id} />
        <Button type="submit" variant="ghost" disabled={removing || syncing}>Disconnect</Button>
      </form>
      {synced?.ok ? <span className="text-xs text-sage">{synced.ok}</span> : null}
      {synced?.error ? <span role="alert" className="text-xs text-red">{synced.error}</span> : null}
      {removed?.error ? <span role="alert" className="text-xs text-red">{removed.error}</span> : null}
    </div>
  );
}
