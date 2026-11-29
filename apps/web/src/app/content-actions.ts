"use server";

// Content calendar actions. Nothing here posts anything: asking to schedule a
// social post creates an approval (request_content_publish), and there is no
// posting runner yet.

import { redirect } from "next/navigation";
import { refresh } from "next/cache";
import { RULES, validatePost, type Media, type Network } from "@climbos/social";
import { createClient, currentUser } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { KINDS, cleanChannels, goesOut, textFor, type ContentKind, type ContentStatus } from "@/lib/content";
import type { FormState } from "./actions";

const s = (fd: FormData, k: string, max = 300) => String(fd.get(k) ?? "").trim().slice(0, max);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KIND_SET = new Set<string>(KINDS.map((k) => k.value));

async function editable(fd: FormData) {
  const ws = await workspaceBySlug(s(fd, "slug", 60));
  if (!ws || ws.role === "viewer") return null;
  return ws;
}

function dbError(message: string | undefined, fallback: string): string {
  // Our own trigger and function messages are written for people; others aren't.
  if (
    message &&
    /^(Posts are scheduled|This post was already|Pick |Write the post|Only |Post not found|That plan item|That campaign|The owner must|Media links)/.test(message)
  ) {
    return message;
  }
  return fallback;
}

/** An ISO instant from the browser (it converts the local time), or null. */
function instant(raw: string): string | null | "bad" {
  if (!raw) return null;
  const t = Date.parse(raw);
  if (Number.isNaN(t)) return "bad";
  return new Date(t).toISOString();
}

export async function createContent(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await editable(fd);
  if (!ws) return { error: "Only owners and editors can add content." };
  const title = s(fd, "title", 200);
  if (!title) return { error: "Give it a title." };
  const kind = s(fd, "kind", 20) || "social";
  if (!KIND_SET.has(kind)) return { error: "Pick what kind of content this is." };
  const at = instant(s(fd, "scheduled_at", 40));
  if (at === "bad") return { error: "That date isn't valid." };
  const channels = cleanChannels(fd.getAll("channels").map(String));
  const user = await currentUser();
  const supabase = await createClient();
  const { error } = await supabase.from("content_items").insert({
    workspace_id: ws.id,
    title,
    kind,
    channels,
    scheduled_at: at,
    status: at ? "draft" : "idea",
    owner_id: user?.id ?? null,
    created_by: user?.id ?? null,
  });
  if (error) return { error: dbError(error.message, "We couldn't add it.") };
  refresh();
  return { ok: at ? "Added to the calendar as a draft." : "Added to your ideas." };
}

export async function createIdeaFromPlanItem(fd: FormData): Promise<void> {
  const ws = await editable(fd);
  if (!ws) return;
  const planItemId = s(fd, "plan_item_id", 60);
  if (!UUID.test(planItemId)) return;
  const supabase = await createClient();
  const { data: item } = await supabase.from("plan_items").select("id, title, why, module").eq("id", planItemId).eq("workspace_id", ws.id).maybeSingle();
  if (!item) return;
  const user = await currentUser();
  const kind: ContentKind = /social/i.test(item.module) ? "social" : /content|seo|blog/i.test(item.module) ? "blog" : "other";
  await supabase.from("content_items").insert({
    workspace_id: ws.id,
    title: item.title.slice(0, 200),
    body: item.why.slice(0, 20000),
    kind,
    status: "idea",
    plan_item_id: item.id,
    owner_id: user?.id ?? null,
    created_by: user?.id ?? null,
  });
  refresh();
}

type Saved = { id: string; kind: ContentKind; channels: Network[]; body: string; channelText: Record<string, string>; media: Media[]; at: string | null };

/** Validates the editor form and writes it. Returns the saved values or an error. */
async function save(fd: FormData, wsId: string): Promise<Saved | { error: string }> {
  const id = s(fd, "id", 60);
  if (!UUID.test(id)) return { error: "Post not found." };
  const title = s(fd, "title", 200);
  if (!title) return { error: "Give it a title." };
  const kind = s(fd, "kind", 20);
  if (!KIND_SET.has(kind)) return { error: "Pick what kind of content this is." };
  const body = String(fd.get("body") ?? "").slice(0, 20000);
  const channels = cleanChannels(fd.getAll("channels").map(String));
  const channelText: Record<string, string> = {};
  for (const c of channels) {
    const t = String(fd.get(`text_${c}`) ?? "");
    if (t.trim() && t !== body) channelText[c] = t.slice(0, 20000);
  }
  const at = instant(s(fd, "scheduled_at", 40));
  if (at === "bad") return { error: "That date isn't valid." };

  const urls = String(fd.get("media") ?? "")
    .split(/\r?\n/)
    .map((u) => u.trim())
    .filter(Boolean);
  if (urls.length > 10) return { error: "Add at most 10 images or videos." };
  for (const u of urls) {
    if (!/^https:\/\/\S+$/i.test(u) || u.length > 2000) return { error: "Media links must start with https://." };
  }

  const status = s(fd, "status", 20) as ContentStatus;
  const allowed: ContentStatus[] = goesOut(kind, channels) ? ["idea", "draft", "cancelled"] : ["idea", "draft", "scheduled", "published", "cancelled"];
  const supabase = await createClient();
  const { data: current } = await supabase.from("content_items").select("status, kind, channels").eq("id", id).eq("workspace_id", wsId).maybeSingle();
  if (!current) return { error: "Post not found." };
  // Keep a scheduled post's status as it is; the database moves it back to
  // draft if what was approved changed.
  const keep = current.status === "scheduled" && status === "scheduled";
  if (!keep && !allowed.includes(status)) {
    return { error: "Posts that go out through climbOS are scheduled only through an approval." };
  }
  if ((status === "scheduled" || status === "published") && !at) return { error: "Pick a date first." };

  const owner = s(fd, "owner_id", 60);
  const campaign = s(fd, "campaign_id", 60);
  const planItem = s(fd, "plan_item_id", 60);
  const { error } = await supabase
    .from("content_items")
    .update({
      title,
      kind,
      body,
      channels,
      channel_text: channelText,
      scheduled_at: at,
      media_urls: urls,
      status,
      owner_id: UUID.test(owner) ? owner : null,
      campaign_id: UUID.test(campaign) ? campaign : null,
      plan_item_id: UUID.test(planItem) ? planItem : null,
    })
    .eq("id", id)
    .eq("workspace_id", wsId);
  if (error) return { error: dbError(error.message, "We couldn't save it.") };
  return { id, kind: kind as ContentKind, channels, body, channelText, media: urls.map((url) => ({ url })), at };
}

/** Save, or save and ask for approval to schedule (intent=request). */
export async function saveContent(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await editable(fd);
  if (!ws) return { error: "Only owners and editors can change content." };
  const saved = await save(fd, ws.id);
  if ("error" in saved) return saved;
  if (s(fd, "intent", 20) !== "request") {
    refresh();
    return { ok: "Saved." };
  }

  if (!saved.channels.length) return { error: "Saved. Pick at least one channel to ask for approval." };
  if (!saved.at || Date.parse(saved.at) <= Date.now()) return { error: "Saved. Pick a time in the future to ask for approval." };
  for (const c of saved.channels) {
    const problems = validatePost(textFor(saved.body, saved.channelText, c), c, saved.media).filter((p) => p.severity === "error");
    if (problems.length) return { error: `Saved, but ${RULES[c].label} won't take it yet: ${problems[0]!.message}` };
  }
  const supabase = await createClient();
  const { error } = await supabase.rpc("request_content_publish", { item: saved.id });
  if (error) return { error: dbError(error.message, "Saved, but we couldn't send the request.") };
  refresh();
  return { ok: "Saved and sent for approval. It's scheduled once an owner or editor approves it in Approvals. Nothing is posted yet: posting isn't switched on." };
}

/** Quick status changes from the item page: unschedule, cancel, restore. */
export async function setContentStatus(fd: FormData): Promise<void> {
  const ws = await editable(fd);
  if (!ws) return;
  const id = s(fd, "id", 60);
  const to = s(fd, "to", 20);
  if (!UUID.test(id) || !["idea", "draft", "cancelled"].includes(to)) return;
  const supabase = await createClient();
  await supabase.from("content_items").update({ status: to }).eq("id", id).eq("workspace_id", ws.id);
  refresh();
}

export async function deleteContent(fd: FormData): Promise<void> {
  const ws = await editable(fd);
  if (!ws) return;
  const id = s(fd, "id", 60);
  if (!UUID.test(id)) return;
  const supabase = await createClient();
  await supabase.from("content_items").delete().eq("id", id).eq("workspace_id", ws.id);
  redirect(`/app/${ws.slug}/calendar`);
}
