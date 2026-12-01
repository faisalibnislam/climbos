// Leads › Scoring › Topics: the built-in starter topics (by category and
// industry) and the workspace's own, which anyone on the team can add, change
// or archive. Signals are placed under the nearest topic.

import { Disclosure, Pill, Section } from "@/components/ui";
import { createClient } from "@/lib/supabase/server";
import { TopicEditor, type TopicOption, type OwnTopic } from "./topic-form";

type Row = { id: string; parent_id: string | null; kind: string; name: string; keywords: string[]; workspace_id: string | null; archived_at: string | null };

export async function TopicsSection({ slug, workspaceId, canEdit }: { slug: string; workspaceId: string; canEdit: boolean }) {
  const supabase = await createClient();
  const cols = "id, parent_id, kind, name, keywords, workspace_id, archived_at";
  const [builtInRes, ownRes] = await Promise.all([
    supabase.from("intent_topics").select(cols).is("workspace_id", null).order("name").limit(500),
    supabase.from("intent_topics").select(cols).eq("workspace_id", workspaceId).order("name").limit(500),
  ]);
  const rows = [...((builtInRes.data ?? []) as Row[]), ...((ownRes.data ?? []) as Row[])];
  const builtIn = rows.filter((t) => !t.workspace_id);
  const own = rows.filter((t) => t.workspace_id === workspaceId);
  const tops = builtIn.filter((t) => !t.parent_id);
  const children = (id: string) => rows.filter((t) => t.parent_id === id && !t.archived_at);
  const parents: TopicOption[] = rows.filter((t) => !t.archived_at && (t.kind === "category" || t.kind === "industry")).map((t) => ({ id: t.id, name: t.name, kind: t.kind }));
  const ownTopics: OwnTopic[] = own.map((t) => ({ id: t.id, parentId: t.parent_id, kind: t.kind, name: t.name, keywords: t.keywords ?? [], archived: !!t.archived_at }));
  return (
    <Section title="Topics" description="What signals are about; add your own products, competitors and problems.">
      <div className="grid gap-section lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <TopicEditor slug={slug} parents={parents} topics={ownTopics} canEdit={canEdit} />
        <div className="flex flex-col gap-2">
          <p className="text-ui font-medium">Built in</p>
          <ul className="flex flex-col gap-1">
            {tops.map((t) => {
              const kids = children(t.id).filter((k) => !k.workspace_id);
              return (
                <li key={t.id} className="rounded-card border border-line bg-surface px-3 py-2">
                  <Disclosure
                    summary={
                      <span className="flex min-w-0 flex-1 items-center gap-2 text-ui">
                        <span className="truncate">{t.name}</span>
                        <span className="text-meta text-fg-2">{t.kind === "industry" ? "Industry" : "Category"}</span>
                        <span className="tnum ml-auto text-meta text-fg-2">{kids.length}</span>
                      </span>
                    }
                    panelClassName="flex flex-col gap-1.5 pt-2"
                  >
                    {kids.map((k) => (
                      <div key={k.id} className="flex flex-col gap-0.5">
                        <p className="text-meta">
                          {k.name} <span className="text-fg-2">· {k.kind}</span>
                        </p>
                        {k.keywords.length ? (
                          <div className="flex flex-wrap gap-1">
                            {k.keywords.slice(0, 8).map((w) => (
                              <Pill key={w}>{w}</Pill>
                            ))}
                          </div>
                        ) : null}
                      </div>
                    ))}
                    {!kids.length ? <p className="text-meta text-fg-2">No topics under it yet.</p> : null}
                  </Disclosure>
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    </Section>
  );
}
