"use client";

import { useState, useSyncExternalStore } from "react";
import {
  RULES,
  adaptPost,
  bestTimes,
  countLength,
  nextBestSlot,
  validatePost,
  type BusinessType,
  type Network,
} from "@climbos/social";
import { saveContent } from "@/app/content-actions";
import type { FormState } from "@/app/actions";
import { FormMessage, useActionForm, type FormAction } from "@/components/action-form";
import { SubmitButton } from "@/components/submit-button";
import { Button, Card, Checkbox, DateTimePicker, Eyebrow, Field, inputClass, Select, textareaClass, Tooltip } from "@/components/ui";
import { IconCheck, IconX } from "@/components/icons";
import { CHANNELS, KINDS, cleanChannels, goesOut, textFor, type ContentKind, type ContentStatus } from "@/lib/content";
import { isStorageRef, toSocialMedia, type MediaItem } from "@/lib/content-media";
import { MediaField } from "./media-field";

export type EditorValues = {
  id: string;
  title: string;
  body: string;
  kind: ContentKind;
  channels: string[];
  channelText: Record<string, string>;
  scheduledAt: string | null;
  status: ContentStatus;
  media: MediaItem[];
  ownerId: string | null;
  campaignId: string | null;
  planItemId: string | null;
};

type Option = { id: string; label: string };

const subscribe = () => () => {};
const useIsClient = () => useSyncExternalStore(subscribe, () => true, () => false);

const p2 = (n: number) => String(n).padStart(2, "0");
/** An instant as a datetime-local value in the viewer's time zone. */
function toLocal(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}T${p2(d.getHours())}:${p2(d.getMinutes())}`;
}

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

// The browser turns the local date and time into an instant.
const saveWithInstant: FormAction<FormState> = (prev, fd) => {
  const local = String(fd.get("when") ?? "");
  fd.set("scheduled_at", local ? new Date(local).toISOString() : "");
  return saveContent(prev, fd);
};

export function ContentEditor({
  slug,
  workspaceId,
  mediaPreviews,
  values,
  readOnly,
  businessType,
  campaigns,
  planItems,
  people,
}: {
  slug: string;
  workspaceId: string;
  /** Signed links for uploaded files, by media ref. */
  mediaPreviews: Record<string, string>;
  values: EditorValues;
  readOnly: boolean;
  businessType: BusinessType;
  campaigns: Option[];
  planItems: Option[];
  people: Option[];
}) {
  // An edit form: everything stays as it is after a save.
  const { state, form } = useActionForm<FormState>(saveWithInstant, { resetOnSuccess: false });
  const isClient = useIsClient();
  // null until someone changes it; the saved time is read in the viewer's time zone on the client.
  const [when, setWhen] = useState<string | null>(null);
  const [kind, setKind] = useState<ContentKind>(values.kind);
  const [body, setBody] = useState(values.body);
  const [channels, setChannels] = useState<Network[]>(cleanChannels(values.channels));
  const [own, setOwn] = useState<Record<string, string>>(values.channelText);
  const [editing, setEditing] = useState<Record<string, boolean>>(() => Object.fromEntries(Object.keys(values.channelText).map((c) => [c, true])));
  const [media, setMedia] = useState<MediaItem[]>(values.media);
  const [previews, setPreviews] = useState<Record<string, string>>(mediaPreviews);

  const outgoing = goesOut(kind, channels);
  const scheduledLocked = values.status === "scheduled" && outgoing;
  const statusOptions: ContentStatus[] = outgoing ? ["idea", "draft", "cancelled"] : ["idea", "draft", "scheduled", "published", "cancelled"];
  const mediaList = toSocialMedia(media);
  const previewOf = (m: MediaItem) => previews[m.ref] ?? (isStorageRef(m.ref) ? undefined : m.ref);

  const checks = channels.map((c) => {
    const text = textFor(body, own, c);
    const problems = validatePost(text, c, mediaList);
    return { c, text, length: countLength(text, c), problems };
  });
  const blocked = checks.some((x) => x.problems.some((p) => p.severity === "error"));
  const canRequest = !readOnly && outgoing && (values.status === "idea" || values.status === "draft");

  const toggle = (c: Network) => setChannels((cs) => (cs.includes(c) ? cs.filter((x) => x !== c) : cleanChannels([...cs, c])));

  const suggest = () => {
    const first = channels[0];
    if (!first || !isClient) return;
    const now = new Date();
    const slot = nextBestSlot(first, businessType, { year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate(), hour: now.getHours() });
    if (slot) setWhen(`${slot.year}-${p2(slot.month)}-${p2(slot.day)}T${p2(slot.hour)}:00`);
  };

  const times = channels[0] ? bestTimes(channels[0], businessType) : null;

  return (
    <form {...form} className="grid gap-4 lg:grid-cols-[1fr_320px]">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="id" value={values.id} />
      <fieldset disabled={readOnly} className="contents">
        <div className="flex flex-col gap-4">
          <Card className="flex flex-col gap-3 p-4">
            <Field label="Title" hint="For your calendar; it isn't posted.">
              <input name="title" defaultValue={values.title} required maxLength={200} className={inputClass} />
            </Field>
            <Field label="Text" hint={channels.length ? "Used for every channel unless you write a version for one below." : undefined}>
              <textarea name="body" value={body} onChange={(e) => setBody(e.target.value)} rows={6} maxLength={20000} className={textareaClass} />
            </Field>
            <fieldset className="flex flex-col gap-1.5">
              <legend className="mb-1.5 text-[13px] font-medium">Channels</legend>
              <div className="flex flex-wrap gap-x-3 gap-y-1">
                {CHANNELS.map((c) => (
                  <label key={c.value} className="flex items-center gap-1.5 text-[13px] text-fg-2">
                    <Checkbox name="channels" value={c.value} checked={channels.includes(c.value)} onCheckedChange={() => toggle(c.value)} disabled={readOnly} />
                    {c.label}
                  </label>
                ))}
              </div>
            </fieldset>
          </Card>

          {checks.map(({ c, text, length, problems }) => {
            const r = RULES[c];
            const over = length > r.maxLength;
            return (
              <Card key={c} className="flex flex-col gap-2 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-[14px]">{r.label}</h3>
                  <span className={`tnum text-xs ${over ? "font-medium text-red" : "text-fg-2"}`}>
                    {length.toLocaleString("en")} / {r.maxLength.toLocaleString("en")}
                  </span>
                </div>
                {editing[c] ? (
                  <textarea
                    name={`text_${c}`}
                    value={own[c] ?? body}
                    onChange={(e) => setOwn((o) => ({ ...o, [c]: e.target.value }))}
                    rows={4}
                    aria-label={`Text for ${r.label}`}
                    className={textareaClass}
                  />
                ) : (
                  <p className="whitespace-pre-wrap rounded-md bg-surface-2 px-3 py-2 text-[13px] text-fg-2">{text || "Nothing written yet."}</p>
                )}
                {media.length ? (
                  <ul className="flex flex-wrap gap-2" aria-label={`Media on ${r.label}`}>
                    {media.map((m, i) => {
                      const url = previewOf(m);
                      const altSent = m.kind === "image" || r.videoAltText;
                      return (
                        <li key={`${m.ref}-${i}`} className="flex w-24 flex-col gap-1">
                          <div className="aspect-square overflow-hidden rounded bg-surface-2">
                            {url ? (
                              m.kind === "video" ? (
                                <video src={url} muted playsInline preload="metadata" className="size-full object-cover" aria-label={altSent ? m.alt || "Video" : "Video"} />
                              ) : (
                                // eslint-disable-next-line @next/next/no-img-element -- signed and local links, not optimisable
                                <img src={url} alt={m.alt} className="size-full object-cover" />
                              )
                            ) : null}
                          </div>
                          <Tooltip content={m.alt} className="block min-w-0">
                            <p className="line-clamp-2 text-[11px] text-fg-2">
                              {altSent ? (m.alt ? `Alt: ${m.alt}` : "No description") : "Description not sent"}
                            </p>
                          </Tooltip>
                        </li>
                      );
                    })}
                  </ul>
                ) : null}
                {problems.length ? (
                  <ul className="flex flex-col gap-1">
                    {problems.map((p) => (
                      <li key={p.code} className={`flex items-start gap-1.5 text-xs ${p.severity === "error" ? "text-red" : "text-amber"}`}>
                        <IconX className="mt-px size-3 shrink-0" /> {p.message}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="flex items-center gap-1.5 text-xs text-sage"><IconCheck className="size-3" /> Fits {r.label}.</p>
                )}
                <div className="flex flex-wrap gap-1">
                  {!editing[c] ? (
                    <Button type="button" variant="ghost" size="sm" onClick={() => { setEditing((e) => ({ ...e, [c]: true })); setOwn((o) => ({ ...o, [c]: o[c] ?? body })); }}>
                      Write a version for {r.label}
                    </Button>
                  ) : (
                    <Button type="button" variant="ghost" size="sm" onClick={() => { setEditing((e) => ({ ...e, [c]: false })); setOwn((o) => { const n = { ...o }; delete n[c]; return n; }); }}>
                      Use the main text
                    </Button>
                  )}
                  {over ? (
                    <Button type="button" variant="ghost" size="sm" onClick={() => { setEditing((e) => ({ ...e, [c]: true })); setOwn((o) => ({ ...o, [c]: adaptPost(text, c).text })); }}>
                      Trim to fit
                    </Button>
                  ) : null}
                </div>
                <p className="text-xs text-fg-2">{r.linkNote}</p>
              </Card>
            );
          })}
        </div>

        <div className="flex flex-col gap-4">
          <Card className="flex flex-col gap-3 p-4">
            <Field label="Kind">
              <Select
                name="kind"
                aria-label="Kind"
                value={kind}
                onValueChange={(v) => setKind(v as ContentKind)}
                disabled={readOnly}
                options={KINDS.map((k) => ({ value: k.value, label: k.label }))}
              />
            </Field>
            <Field label="When" hint="In your time zone.">
              {isClient ? (
                <DateTimePicker name="when" aria-label="When" value={when ?? toLocal(values.scheduledAt)} onValueChange={setWhen} disabled={readOnly} />
              ) : (
                <div className="h-8 rounded-md border border-line-2 bg-surface" />
              )}
            </Field>
            {times ? (
              <div className="flex flex-col gap-1 rounded-md bg-surface-2 px-3 py-2">
                <Eyebrow>Suggested times for {RULES[times.network].label}</Eyebrow>
                {times.windows.map((w, i) => (
                  <p key={i} className="text-xs text-fg-2">
                    {w.days.map((d) => DAY_NAMES[d]).join(", ")} at {w.hours.map((h) => `${p2(h)}:00`).join(", ")}
                  </p>
                ))}
                <p className="text-xs text-fg-2">{times.note}</p>
                <Button type="button" variant="ghost" size="sm" className="self-start" onClick={suggest}>Use the next one</Button>
              </div>
            ) : null}
            <Field label="Status" hint={outgoing ? "Scheduling needs an approval." : undefined}>
              {scheduledLocked || (outgoing && values.status === "published") ? (
                <>
                  <input type="hidden" name="status" value={values.status} />
                  <p className="text-[13px] text-fg-2">{values.status === "scheduled" ? "Scheduled (approved)" : "Published"}</p>
                </>
              ) : (
                <Select
                  name="status"
                  aria-label="Status"
                  defaultValue={statusOptions.includes(values.status) ? values.status : "draft"}
                  disabled={readOnly}
                  options={statusOptions.map((st) => ({ value: st, label: st[0]!.toUpperCase() + st.slice(1) }))}
                />
              )}
            </Field>
          </Card>

          <Card className="flex flex-col gap-3 p-4">
            <input type="hidden" name="media_json" value={JSON.stringify(media)} />
            <MediaField
              workspaceId={workspaceId}
              items={media}
              onChange={setMedia}
              previews={previews}
              onPreview={(ref, url) => setPreviews((p) => ({ ...p, [ref]: url }))}
              channels={channels}
              disabled={readOnly}
            />
            <Field label="Owner">
              <Select
                name="owner_id"
                aria-label="Owner"
                defaultValue={values.ownerId ?? ""}
                disabled={readOnly}
                options={[{ value: "", label: "Nobody" }, ...people.map((p) => ({ value: p.id, label: p.label }))]}
              />
            </Field>
            <Field label="Campaign">
              <Select
                name="campaign_id"
                aria-label="Campaign"
                defaultValue={values.campaignId ?? ""}
                disabled={readOnly}
                options={[{ value: "", label: "None" }, ...campaigns.map((c) => ({ value: c.id, label: c.label }))]}
              />
            </Field>
            <Field label="Growth plan item">
              <Select
                name="plan_item_id"
                aria-label="Growth plan item"
                defaultValue={values.planItemId ?? ""}
                disabled={readOnly}
                options={[{ value: "", label: "None" }, ...planItems.map((p) => ({ value: p.id, label: p.label }))]}
              />
            </Field>
          </Card>

          {!readOnly ? (
            <Card className="flex flex-col gap-2 p-4">
              <div className="flex flex-wrap gap-2">
                <SubmitButton name="intent" value="save" variant="secondary">Save</SubmitButton>
                {canRequest ? (
                  <SubmitButton name="intent" value="request" disabled={blocked || channels.length === 0}>
                    Save and ask for approval
                  </SubmitButton>
                ) : null}
              </div>
              {canRequest && blocked ? <p className="text-xs text-fg-2">Fix the problems in red first.</p> : null}
              <FormMessage state={state} />
            </Card>
          ) : null}
        </div>
      </fieldset>
    </form>
  );
}
