"use client";

// The workspace's own topics: add one (a product, service, competitor,
// problem, industry or category, under a parent if you like, with the words
// that place a signal under it), change it, or archive it.

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { archiveTopic, saveTopic } from "@/app/intel-actions";
import type { FormState } from "@/app/actions";
import { FormMessage, useActionForm } from "@/components/action-form";
import { SubmitButton } from "@/components/submit-button";
import { Button, Field, Select, inputClass, toast } from "@/components/ui";
import { TOPIC_KINDS, TOPIC_KIND_LABEL } from "@climbos/leads/intel";

export type TopicOption = { id: string; name: string; kind: string };
export type OwnTopic = { id: string; parentId: string | null; kind: string; name: string; keywords: string[]; archived: boolean };

function TopicForm({ slug, parents, topic, onDone }: { slug: string; parents: TopicOption[]; topic: OwnTopic | null; onDone: () => void }) {
  const router = useRouter();
  const { state, form } = useActionForm<FormState>(saveTopic, {
    onResult: (s) => {
      if (s?.error) return;
      toast(s?.ok ?? "Saved", { tone: "success" });
      router.refresh();
      onDone();
    },
  });
  return (
    <form {...form} className="grid gap-3 rounded-card border border-line bg-surface p-4 sm:grid-cols-2">
      <input type="hidden" name="slug" value={slug} />
      {topic ? <input type="hidden" name="id" value={topic.id} /> : null}
      <Field label="Name">
        <input name="name" required maxLength={80} defaultValue={topic?.name ?? ""} placeholder="Acme CRM" className={inputClass} />
      </Field>
      <Field label="Kind">
        <Select name="kind" defaultValue={topic?.kind ?? "product"} options={TOPIC_KINDS.map((k) => ({ value: k, label: TOPIC_KIND_LABEL[k] }))} />
      </Field>
      <Field label="Under" className="sm:col-span-2">
        <Select name="parent" defaultValue={topic?.parentId ?? ""} options={[{ value: "", label: "Nothing (a top-level topic)" }, ...parents.filter((p) => p.id !== topic?.id).map((p) => ({ value: p.id, label: p.name }))]} />
      </Field>
      <Field label="Words that place a signal here" hint="Comma separated; a signal mentioning any of them goes under this topic." className="sm:col-span-2">
        <input name="keywords" maxLength={2000} defaultValue={topic?.keywords.join(", ") ?? ""} placeholder="acme crm, acme" className={inputClass} />
      </Field>
      <FormMessage state={state?.error ? state : null} className="sm:col-span-2" />
      <div className="flex justify-end gap-2 sm:col-span-2">
        <Button type="button" variant="ghost" size="sm" onClick={onDone}>
          Cancel
        </Button>
        <SubmitButton size="sm" pendingLabel="Saving…">
          {topic ? "Save topic" : "Add topic"}
        </SubmitButton>
      </div>
    </form>
  );
}

export function TopicEditor({ slug, parents, topics, canEdit }: { slug: string; parents: TopicOption[]; topics: OwnTopic[]; canEdit: boolean }) {
  const router = useRouter();
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const [pending, start] = useTransition();
  const archive = (t: OwnTopic) =>
    start(async () => {
      const r = await archiveTopic(slug, t.id, !t.archived);
      if (r.ok) router.refresh();
      else toast(r.error, { tone: "error" });
    });
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <p className="text-ui font-medium">Your topics</p>
        {canEdit && editing !== "new" ? (
          <Button type="button" variant="secondary" size="sm" onClick={() => setEditing("new")}>
            Add a topic
          </Button>
        ) : null}
      </div>
      {editing === "new" ? <TopicForm slug={slug} parents={parents} topic={null} onDone={() => setEditing(null)} /> : null}
      {topics.length ? (
        <ul className="flex flex-col overflow-hidden rounded-card border border-line bg-surface">
          {topics.map((t) =>
            editing === t.id ? (
              <li key={t.id} className="border-b border-line p-2 last:border-0">
                <TopicForm slug={slug} parents={parents} topic={t} onDone={() => setEditing(null)} />
              </li>
            ) : (
              <li key={t.id} className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2 last:border-0">
                <span className={`min-w-0 flex-1 text-ui ${t.archived ? "text-fg-2 line-through" : ""}`}>
                  {t.name} <span className="text-meta text-fg-2">· {TOPIC_KIND_LABEL[t.kind as keyof typeof TOPIC_KIND_LABEL] ?? t.kind}</span>
                </span>
                {canEdit ? (
                  <>
                    {!t.archived ? (
                      <Button type="button" variant="ghost" size="sm" onClick={() => setEditing(t.id)}>
                        Edit
                      </Button>
                    ) : null}
                    <Button type="button" variant="ghost" size="sm" disabled={pending} onClick={() => archive(t)}>
                      {t.archived ? "Restore" : "Archive"}
                    </Button>
                  </>
                ) : null}
              </li>
            ),
          )}
        </ul>
      ) : editing !== "new" ? (
        <p className="text-meta text-fg-2">None yet. Add the products, services, competitors or problems that matter to you.</p>
      ) : null}
    </div>
  );
}
