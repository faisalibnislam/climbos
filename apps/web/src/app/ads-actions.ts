"use server";

// Ads actions. Nothing here reaches Meta or Google or spends anything: asking
// to launch creates an approval that only the workspace owner can approve
// (request_ad_campaign_launch), and the worker launches approved campaigns.

import { redirect } from "next/navigation";
import { refresh } from "next/cache";
import { isAdCurrency, parseMoney } from "@climbos/ads";
import { createClient, currentUser } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { checkCampaign, parseCampaignInput, type AccountOption } from "@/lib/ads";
import type { FormState } from "./actions";

const s = (fd: FormData, k: string, max = 300) => String(fd.get(k) ?? "").trim().slice(0, max);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function editable(fd: FormData) {
  const ws = await workspaceBySlug(s(fd, "slug", 60));
  if (!ws || ws.role === "viewer") return null;
  return ws;
}

/** Our own trigger and function messages are written for people; others aren't. */
function dbError(message: string | undefined, fallback: string): string {
  if (
    message &&
    /^(Only |This ad account|That ad account|That connection|An ad account|Campaigns |New campaigns|A launched|Raising |This campaign|The campaign|The workspace|Set a monthly|Your monthly|The total cap|The daily budget|Pick |Add |Launched campaigns|Pause or end|Enter a monthly|climbOS can't|The approval|It has reached|Its end date|Campaign not found)/.test(
      message,
    )
  ) {
    return message;
  }
  return fallback;
}

// ---------------------------------------------------------------------------
// Accounts and the monthly cap
// ---------------------------------------------------------------------------

export async function addAdAccount(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await editable(fd);
  if (!ws) return { error: "Only owners and editors can add ad accounts." };
  const platform = s(fd, "platform", 10);
  if (platform !== "meta" && platform !== "google") return { error: "Pick Meta or Google." };
  const external = s(fd, "external_account_id", 40).replace(/^act_/, "").replace(/-/g, "");
  if (platform === "google" ? !/^\d{10}$/.test(external) : !/^\d{5,20}$/.test(external)) {
    return { error: platform === "google" ? "Google Ads customer ids are 10 digits, like 123-456-7890." : "Meta ad account ids are numbers (the part after act_)." };
  }
  const currency = s(fd, "currency", 3).toUpperCase();
  if (!isAdCurrency(currency)) return { error: "Pick the currency the ad account bills in." };
  const name = s(fd, "name", 120) || (platform === "google" ? "Google Ads" : "Meta ads");
  const settings: Record<string, string> = {};
  for (const k of platform === "meta" ? ["page_id", "pixel_id", "instagram_user_id"] : ["login_customer_id"]) {
    const v = s(fd, k, 40).replace(/-/g, "");
    if (v && !/^\d{5,20}$/.test(v)) return { error: "Page, pixel and account ids are numbers." };
    if (v) settings[k] = v;
  }
  if (platform === "meta" && !settings.page_id) return { error: "Add the Facebook Page the ads will run as." };
  const user = await currentUser();
  const supabase = await createClient();
  const { error } = await supabase.from("ad_accounts").insert({
    workspace_id: ws.id,
    platform,
    external_account_id: external,
    name,
    currency,
    settings,
    created_by: user?.id ?? null,
  });
  if (error) return { error: error.code === "23505" ? "That ad account is already added." : dbError(error.message, "We couldn't add the ad account.") };
  refresh();
  return { ok: "Ad account added. Until it's connected, launches are dry runs that show what would be sent." };
}

export async function setSpendCap(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await editable(fd);
  if (!ws) return { error: "Only owners and editors can change the ad cap." };
  const currency = s(fd, "currency", 3).toUpperCase();
  if (!isAdCurrency(currency)) return { error: "Pick a currency." };
  const minor = parseMoney(s(fd, "monthly_cap", 20), currency);
  if (!minor) return { error: "Enter the most you'll spend on ads in a month." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_ad_spend_cap", { ws: ws.id, cap_minor: minor, currency_in: currency });
  if (error) return { error: dbError(error.message, "We couldn't save the cap.") };
  refresh();
  return { ok: "Monthly cap saved." };
}

// ---------------------------------------------------------------------------
// Campaigns
// ---------------------------------------------------------------------------

async function loadContext(wsId: string, accountId: string) {
  const supabase = await createClient();
  const [{ data: account }, { data: cap }] = await Promise.all([
    supabase.from("ad_accounts").select("id, platform, name, currency, external_account_id, status").eq("id", accountId).eq("workspace_id", wsId).maybeSingle(),
    supabase.from("ad_spend_caps").select("monthly_cap_minor, currency").eq("workspace_id", wsId).maybeSingle(),
  ]);
  return {
    supabase,
    account: (account ?? undefined) as AccountOption | undefined,
    cap: cap ? { minor: Number(cap.monthly_cap_minor), currency: String(cap.currency) } : null,
  };
}

/** Saves the builder's draft. With intent "request" it also asks the owner to approve the launch. */
export async function saveCampaign(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await editable(fd);
  if (!ws) return { error: "Only owners and editors can build campaigns." };
  const input = parseCampaignInput(String(fd.get("payload") ?? ""));
  if ("error" in input) return input;
  if (!UUID.test(input.adAccountId)) return { error: "Pick an ad account." };
  if (!input.name) return { error: "Give the campaign a name." };
  const { supabase, account, cap } = await loadContext(ws.id, input.adAccountId);
  if (!account) return { error: "Pick an ad account." };
  const start = Date.parse(input.startAt);
  const end = Date.parse(input.endAt);
  if (Number.isNaN(start) || Number.isNaN(end)) return { error: "Pick a start and end date." };
  if (!(input.dailyBudgetMinor > 0) || !(input.lifetimeCapMinor > 0)) return { error: "Enter a daily budget and a total cap." };

  const request = s(fd, "intent", 20) === "request";
  if (request) {
    const check = checkCampaign(input, account, cap);
    if (check.errors.length) return { error: check.errors[0] };
  }

  const row = {
    ad_account_id: account.id,
    name: input.name,
    objective: input.objective,
    audience: input.audience,
    creatives: input.creatives,
    landing_url: /^https:\/\/\S+$/.test(input.landingUrl) ? input.landingUrl : null,
    url_tags: input.urlTags || null,
    currency: account.currency,
    daily_budget_minor: input.dailyBudgetMinor,
    lifetime_cap_minor: input.lifetimeCapMinor,
    start_at: new Date(start).toISOString(),
    end_at: new Date(end).toISOString(),
  };
  let id = input.id;
  if (id) {
    const { data, error } = await supabase.from("ad_campaign_drafts").update(row).eq("id", id).eq("workspace_id", ws.id).select("id").maybeSingle();
    if (error) return { error: dbError(error.message, "We couldn't save the campaign.") };
    if (!data) return { error: "Campaign not found." };
  } else {
    const user = await currentUser();
    const { data, error } = await supabase.from("ad_campaign_drafts").insert({ ...row, workspace_id: ws.id, created_by: user?.id ?? null }).select("id").single();
    if (error) return { error: dbError(error.message, "We couldn't save the campaign.") };
    id = data.id as string;
  }
  if (request) {
    const { error } = await supabase.rpc("request_ad_campaign_launch", { campaign: id });
    if (error) return { error: dbError(error.message, "Saved, but we couldn't ask for approval.") };
  }
  if (!input.id) redirect(`/app/${ws.slug}/ads/${id}${request ? "?requested=1" : ""}`);
  refresh();
  return { ok: request ? "Sent to the owner for approval. Nothing runs until they approve." : "Saved." };
}

export async function pauseCampaign(fd: FormData): Promise<void> {
  const ws = await editable(fd);
  const id = s(fd, "id", 60);
  if (!ws || !UUID.test(id)) return;
  const supabase = await createClient();
  await supabase.rpc("request_ad_pause", { campaign: id });
  refresh();
}

export async function resumeCampaign(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await editable(fd);
  const id = s(fd, "id", 60);
  if (!ws || !UUID.test(id)) return { error: "Only owners and editors can resume campaigns." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("request_ad_resume", { campaign: id });
  if (error) return { error: dbError(error.message, "We couldn't resume it.") };
  refresh();
  return { ok: "Resuming within a few minutes." };
}

export async function changeBudget(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await editable(fd);
  const id = s(fd, "id", 60);
  if (!ws || !UUID.test(id)) return { error: "Only owners and editors can change budgets." };
  const currency = s(fd, "currency", 3);
  const daily = parseMoney(s(fd, "daily", 20), currency);
  const cap = parseMoney(s(fd, "cap", 20), currency);
  if (!daily || !cap) return { error: "Enter a daily budget and a total cap." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("request_ad_budget_change", { campaign: id, daily, cap });
  if (error) return { error: dbError(error.message, "We couldn't change the budget.") };
  refresh();
  return { ok: data ? "Raising spend needs the owner's approval; it's in Approvals." : "Lowered. climbOS updates the platform within the hour." };
}

export async function deleteCampaign(fd: FormData): Promise<void> {
  const ws = await editable(fd);
  const id = s(fd, "id", 60);
  if (!ws || !UUID.test(id)) return;
  const supabase = await createClient();
  const { error } = await supabase.from("ad_campaign_drafts").delete().eq("id", id).eq("workspace_id", ws.id);
  if (!error) redirect(`/app/${ws.slug}/ads`);
}
