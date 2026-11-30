"use client";

import { useState, useTransition } from "react";
import { deleteLabel, saveLabel } from "@/app/outreach-inbox-actions";
import { Button, Kbd, Pill, Select, inputClass, toast, useConfirm } from "@/components/ui";
import { Sheet } from "../mailboxes/sheet";
import type { LabelOption, Tone } from "./unibox";

const TONES: { value: Tone; label: string }[] = [
  { value: "good", label: "Green" },
  { value: "info", label: "Blue" },
  { value: "neutral", label: "Grey" },
  { value: "warn", label: "Amber" },
  { value: "bad", label: "Red" },
];

/** The Unibox keyboard shortcuts. */
export function ShortcutsSheet({ open, onOpenChange, labels }: { open: boolean; onOpenChange: (o: boolean) => void; labels: LabelOption[] }) {
  const rows: [string, string][] = [
    ["J", "Next conversation"],
    ["K", "Previous conversation"],
    ["E", "Archive"],
    ...labels.slice(0, 8).map((l, i): [string, string] => [String(i + 1), `Label ${l.name}`]),
    ["?", "Show these shortcuts"],
  ];
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title="Keyboard shortcuts" width="w-[360px]">
      <dl className="flex flex-col gap-2 text-[13px]">
        {rows.map(([k, what]) => (
          <div key={k} className="flex items-center justify-between gap-3">
            <dt className="text-fg">{what}</dt>
            <dd>
              <Kbd>{k}</Kbd>
            </dd>
          </div>
        ))}
      </dl>
    </Sheet>
  );
}

/** Your own labels: add and remove. */
export function LabelsSheet({ slug, open, onOpenChange, labels }: { slug: string; open: boolean; onOpenChange: (o: boolean) => void; labels: { key: string; name: string; tone: Tone }[] }) {
  const confirm = useConfirm();
  const [name, setName] = useState("");
  const [tone, setTone] = useState<Tone>("neutral");
  const [pending, start] = useTransition();
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title="Your labels" description="Built-in labels stay. Add your own for anything else." width="w-[400px]">
      <div className="flex flex-col gap-5">
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            start(async () => {
              const r = await saveLabel(slug, name, tone);
              if ("error" in r) toast(r.error, { tone: "error" });
              else {
                toast(`Added ${name.trim()}`, { tone: "success" });
                setName("");
              }
            });
          }}
        >
          <label htmlFor="new-label" className="text-[13px] font-medium">
            New label
          </label>
          <div className="flex gap-2">
            <input id="new-label" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} placeholder="e.g. Partner lead" className={inputClass} />
            <Select aria-label="Colour" className="w-28 shrink-0" value={tone} onValueChange={(v) => setTone(v as Tone)} options={TONES} />
          </div>
          <Button type="submit" variant="secondary" className="self-start" disabled={pending || !name.trim()}>
            Add label
          </Button>
        </form>
        {labels.length ? (
          <ul className="divide-y divide-line rounded-card border border-line">
            {labels.map((l) => (
              <li key={l.key} className="flex items-center justify-between gap-2 px-3 py-2">
                <Pill tone={l.tone}>{l.name}</Pill>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={pending}
                  onClick={async () => {
                    if (!(await confirm({ title: `Remove ${l.name}?`, body: "Conversations with this label keep their messages and lose the label.", confirmLabel: "Remove label", destructive: true }))) return;
                    start(async () => {
                      const r = await deleteLabel(slug, l.key);
                      toast("error" in r ? r.error : `Removed ${l.name}`, { tone: "error" in r ? "error" : "success" });
                    });
                  }}
                >
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[13px] text-fg-2">You haven&apos;t added any labels of your own yet.</p>
        )}
      </div>
    </Sheet>
  );
}
