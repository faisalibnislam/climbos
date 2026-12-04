"use client";

// Settings › Business profile › Offers: what the team sells, the problems
// each offer solves, the industries it's for, the signals that suggest a need
// and who usually decides. Every field saves itself. Opportunities are matched
// to these offers.

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { addOffer, deleteOffer, importOffers, saveOfferField, type OfferFields } from "@/app/intel-actions";
import type { FormState } from "@/app/actions";
import { FormMessage, useActionForm } from "@/components/action-form";
import { AutoText } from "@/components/autosave";
import { PendingProgress } from "@/components/progress";
import { SubmitButton } from "@/components/submit-button";
import { Button, Card, toast } from "@/components/ui";
import { showTrashResult } from "@/components/trash/trash-toast";
import { KIND_LABEL, SIGNAL_KINDS } from "@/lib/intent";

export type OfferValues = { id: string; name: string; problems: string[]; industries: string[]; signals: string[]; buyer_titles: string[]; price_band?: string | null };

const SIGNAL_HINT = `Kinds (${SIGNAL_KINDS.map((k) => `${k} = ${KIND_LABEL[k].toLowerCase()}`).join(", ")}), topic names or words, comma separated.`;

function OfferCard({ slug, offer, readOnly }: { slug: string; offer: OfferValues; readOnly: boolean }) {
  const router = useRouter();
  const [removing, start] = useTransition();
  const save = (field: keyof OfferFields) => (value: string) => saveOfferField(slug, offer.id, field, value);
  // No confirm: it goes to the Trash (its matched opportunities get it back on Undo), and the toast has Undo.
  const remove = () =>
    start(async () => {
      const r = await deleteOffer(slug, offer.id);
      if (!r.ok) return toast(r.error, { tone: "error" });
      router.refresh();
      showTrashResult(slug, { ok: `Moved "${offer.name}" to the Trash.`, undo: r.undo }, () => router.refresh());
    });
  return (
    <Card className="grid gap-4 p-5 sm:grid-cols-2">
      <div className="sm:col-span-2">
        <AutoText label="Offer" initial={offer.name} save={save("name")} disabled={readOnly} maxLength={80} validate={(v) => (v.trim() ? null : "Give the offer a name.")} />
      </div>
      <div className="sm:col-span-2">
        <AutoText label="Problems it solves" hint="One per line, in your customers' words." initial={offer.problems.join("\n")} save={save("problems")} disabled={readOnly} multiline rows={3} maxLength={1600} />
      </div>
      <AutoText label="Price band" hint="Optional, as you'd say it: from £49 a month." initial={offer.price_band ?? ""} save={save("price_band")} disabled={readOnly} maxLength={60} />
      <AutoText label="Industries it's for" hint="Comma separated; empty means your buyers' industries." initial={offer.industries.join(", ")} save={save("industries")} disabled={readOnly} maxLength={1000} />
      <AutoText label="Who usually decides" hint="Job titles, comma separated; empty means your buyer roles." initial={offer.buyer_titles.join(", ")} save={save("buyer_titles")} disabled={readOnly} maxLength={800} />
      <div className="sm:col-span-2">
        <AutoText label="Signals that suggest a need" hint={SIGNAL_HINT} initial={offer.signals.join(", ")} save={save("signals")} disabled={readOnly} maxLength={1600} />
      </div>
      {readOnly ? null : (
        <div className="flex justify-end sm:col-span-2">
          <Button type="button" variant="ghost" size="sm" onClick={() => void remove()} disabled={removing}>
            {removing ? "Removing…" : "Remove offer"}
          </Button>
        </div>
      )}
    </Card>
  );
}

export function OffersEditor({ slug, offers, readOnly }: { slug: string; offers: OfferValues[]; readOnly: boolean }) {
  const router = useRouter();
  const [adding, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const { state, form, pending } = useActionForm<FormState>(importOffers, {
    onResult: (s) => {
      if (s?.ok) router.refresh();
    },
  });
  const add = () =>
    start(async () => {
      setError(null);
      const r = await addOffer(slug);
      if ("error" in r) setError(r.error);
      else router.refresh();
    });
  return (
    <section aria-labelledby="offers-title" className="flex max-w-2xl flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2 id="offers-title" className="text-ui font-medium">
            Offers
          </h2>
          <p className="text-xs text-fg-2">What you sell and the problems it solves; opportunities are matched to these.</p>
        </div>
        {readOnly ? null : (
          <div className="flex flex-wrap items-center gap-2">
            <form {...form}>
              <input type="hidden" name="slug" value={slug} />
              <SubmitButton variant="secondary" size="sm" pendingLabel="Adding…">
                Add from your profile
              </SubmitButton>
            </form>
            <Button type="button" size="sm" onClick={add} disabled={adding}>
              {adding ? "Adding…" : "Add offer"}
            </Button>
          </div>
        )}
      </div>
      <PendingProgress pending={pending || adding} stages={["Adding offers"]} expectedMs={1500} />
      <FormMessage state={state} />
      {error ? (
        <p role="alert" className="text-xs text-red">
          {error}
        </p>
      ) : null}
      {offers.length ? (
        offers.map((o) => <OfferCard key={o.id} slug={slug} offer={o} readOnly={readOnly} />)
      ) : (
        <Card className="flex flex-col gap-1 p-5">
          <p className="text-ui font-medium">No offers yet</p>
          <p className="text-meta text-fg-2">
            {readOnly ? "Nobody has added offers yet." : "Add one, or start from \"What you sell\" above and your buying-signal keywords."}
          </p>
        </Card>
      )}
    </section>
  );
}
