"use client";

// A person's email permission on their page: unsubscribed, on the do-not-contact list (and why, per address), and
// the "Never contact" switch, which puts every address of theirs on the list without erasing them. Turning it off
// takes off only what the switch added: an unsubscribe, a complaint or an erasure stays (the database refuses).

import { useState, useTransition } from "react";
import { setNeverContact } from "@/app/person-actions";
import { Switch, toast } from "@/components/ui";
import { formatDate } from "@/lib/format";
import type { ContactBlock, ContactState } from "@/lib/person-fields";

const REASON: Record<string, string> = {
  manual: "Never contact, set by hand",
  unsubscribed: "They unsubscribed",
  complained: "They marked an email as spam",
  requested: "They asked not to be contacted",
  erased: "Erased before at their request",
  bounced: "Emails to it bounce",
};

export function blockText(b: ContactBlock): string {
  if (b.kind === "domain") return `Their whole domain (${b.value}) is on your do-not-contact list`;
  if (b.kind === "erased") return `${b.value}: erased before at their request`;
  return `${b.value}: ${REASON[b.reason] ?? (b.reason.length < 80 ? b.reason[0]!.toUpperCase() + b.reason.slice(1) : "On your do-not-contact list")}`;
}

export function NeverContact({ slug, id, initial, canEdit }: { slug: string; id: string; initial: ContactState; canEdit: boolean }) {
  const [state, setState] = useState(initial);
  const [pending, start] = useTransition();
  const others = state.blocks.filter((b) => !b.manual);
  const noEmail = state.addresses.length === 0;
  const flip = (on: boolean) =>
    start(async () => {
      const r = await setNeverContact(slug, id, on).catch(() => ({ error: "Couldn't change it. Try again." }));
      if ("error" in r) return void toast(r.error, { tone: "error" });
      setState(r.state);
      toast(on ? "Marked never contact. Outreach and journeys skip them." : "Never contact is off.", { tone: "success" });
    });
  return (
    <div className="flex flex-col gap-3">
      <ul className="flex flex-col gap-1 text-ui">
        {state.unsubscribed_at ? <li>Unsubscribed on {formatDate(state.unsubscribed_at)}</li> : null}
        {others.map((b) => (
          <li key={`${b.kind}:${b.value}`} className="[overflow-wrap:anywhere]">
            {blockText(b)}
          </li>
        ))}
        {!state.unsubscribed_at && !state.blocks.length ? <li className="text-fg-2">Nothing stops climbOS emailing them.</li> : null}
      </ul>
      <Switch
        checked={state.never_contact}
        disabled={!canEdit || pending || (noEmail && !state.never_contact)}
        onCheckedChange={flip}
        label="Never contact"
        description={noEmail ? "Add an email first: the list works by address." : "Outreach, journeys and imports skip all their addresses. Nothing is erased."}
      />
    </div>
  );
}
