import type { Metadata } from "next";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { EMPTY_PAGE, isPageData } from "@/lib/landing";
import { PageEditor } from "./editor";

export const metadata: Metadata = { title: "Edit page" };

type Params = Promise<{ slug: string; id: string }>;

export default function EditPage({ params }: { params: Params }) {
  return (
    <Suspense fallback={<div className="fixed inset-0 z-50 grid place-items-center bg-surface text-[13px] text-fg-3">Opening the editor…</div>}>
      <EditorContent params={params} />
    </Suspense>
  );
}

async function EditorContent({ params }: { params: Params }) {
  const { slug, id } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws || !/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const supabase = await createClient();
  const { data: p } = await supabase
    .from("landing_pages")
    .select("id, slug, title, data, status, theme_color")
    .eq("id", id)
    .eq("workspace_id", ws.id)
    .maybeSingle();
  if (!p) notFound();
  return (
    <PageEditor
      slug={slug}
      id={id}
      title={p.title}
      path={`/p/${slug}/${p.slug}`}
      live={p.status === "published"}
      canEdit={ws.role !== "viewer"}
      initialData={isPageData(p.data) ? p.data : EMPTY_PAGE}
      metadata={{ theme: p.theme_color, business: ws.name }}
    />
  );
}
