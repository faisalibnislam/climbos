// Desktop twin of partner-actions.ts (docs/stage4-conversion.md, "Actions").
// The original imports node:crypto for the tracked link's random code, so the
// actions are copied here, with Web Crypto for the code. Everything else is the
// signed-in person's own client (row-level security), as on the server.
import { refresh } from "next/cache";
import { createClient, currentUser } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import type { FormState } from "./actions";

/** n random bytes as hex (node:crypto's randomBytes(n).toString("hex")). */
const randomHex = (n: number) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, "0")).join("");

const s = (fd: FormData, k: string, max = 300) => String(fd.get(k) ?? "").trim().slice(0, max);
const cents = (v: string) => Math.round(Number(v.replace(/[^0-9.]/g, "")) * 100) || 0;

async function editable(fd: FormData) {
  const ws = await workspaceBySlug(s(fd, "slug", 60));
  if (!ws || ws.role === "viewer") return null;
  return ws;
}

export async function addPartner(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await editable(fd);
  if (!ws) return { error: "Only owners and editors can add partners." };
  const name = s(fd, "name", 200);
  if (!name) return { error: "Enter a name." };
  const handle = s(fd, "handle", 120);
  const network = s(fd, "network", 20) || "instagram";
  const kind = ["creator", "affiliate", "referrer"].includes(s(fd, "kind", 20)) ? s(fd, "kind", 20) : "creator";
  const rate = s(fd, "rate", 6);
  const user = await currentUser();
  const supabase = await createClient();
  const { error } = await supabase.from("partners").insert({
    workspace_id: ws.id,
    name,
    kind,
    email: s(fd, "email", 200) || null,
    niche: s(fd, "niche", 120) || null,
    channels: handle ? [{ network, handle }] : [],
    commission_rate: rate ? Math.min(100, Math.max(0, Number(rate))) : null,
    created_by: user?.id,
  });
  if (error) return { error: "We couldn't add the partner." };
  refresh();
  return { ok: "Added" };
}

/** Moves a partner to another stage, straight from the row (it saves on change). */
export async function setPartnerStage(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await editable(fd);
  if (!ws) return { error: "Only owners and editors can change a partner's stage." };
  const stage = s(fd, "stage", 20);
  if (!["prospect", "contacted", "negotiating", "active", "paused", "ended"].includes(stage)) return { error: "Pick a stage." };
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("partners")
    .update({ stage, updated_at: new Date().toISOString() })
    .eq("id", s(fd, "id", 60))
    .eq("workspace_id", ws.id)
    .select("id");
  if (error || !data?.length) return { error: "We couldn't change the stage. Try again." };
  refresh();
  return { ok: "Saved" };
}

export async function createLink(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await editable(fd);
  if (!ws) return { error: "Only owners and editors can create links." };
  let destination = s(fd, "destination", 500);
  if (destination && !/^https?:\/\//.test(destination)) destination = `https://${destination}`;
  try {
    new URL(destination);
  } catch {
    return { error: "Enter the page the link should open, like acme.com/spring." };
  }
  const supabase = await createClient();
  const user = await currentUser();
  const code = `${s(fd, "prefix", 12).toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 10) || "c"}-${randomHex(3)}`;
  const { error } = await supabase.from("tracked_links").insert({
    workspace_id: ws.id,
    code,
    destination,
    partner_id: s(fd, "partner_id", 60) || null,
    label: s(fd, "label", 120) || null,
    discount_code: s(fd, "discount_code", 40) || null,
    created_by: user?.id,
  });
  if (error) return { error: "We couldn't create the link." };
  refresh();
  return { ok: code };
}

export async function recordCommission(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await editable(fd);
  if (!ws) return { error: "Only owners and editors can record commissions." };
  const kind = s(fd, "kind", 20);
  if (!["sale", "lead", "fee", "payout", "adjustment"].includes(kind)) return { error: "Choose a type." };
  const amount = cents(s(fd, "amount", 20));
  if (!amount) return { error: "Enter an amount." };
  const supabase = await createClient();
  const user = await currentUser();
  const { error } = await supabase.from("commissions").insert({
    workspace_id: ws.id,
    partner_id: s(fd, "partner_id", 60),
    amount_cents: kind === "payout" ? -amount : amount,
    kind,
    reference: s(fd, "reference", 120) || null,
    note: s(fd, "note", 300) || null,
    created_by: user?.id,
  });
  if (error) return { error: error.code === "23505" ? "That reference is already recorded." : "We couldn't record it." };
  refresh();
  return { ok: "Recorded" };
}
