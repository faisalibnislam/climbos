"use server";

// Ads actions. Nothing here reaches Meta or Google or spends anything: asking
// to launch creates an approval that only the workspace owner can approve
// (request_ad_campaign_launch), and the worker launches approved campaigns.

import { redirect } from "next/navigation";
import { refresh } from "next/cache";
import {
  googleDiscoverCustomers,
  googleRevoke,
  isAdCurrency,
  metaAppSecretProof,
  metaDiscover,
  metaRevoke,
  parseMoney,
  refreshGoogleAccessToken,
  type GoogleAdsCustomer,
  type MetaAdAccount,
} from "@climbos/ads";
import {
  adsErrorMessage,
  adsFetch,
  googleAdsApp,
  googleAdsConfigured,
  metaAdsConfigured,
  metaApp,
  type AdTokens,
  type GoogleConnectionSettings,
  type MetaConnectionSettings,
} from "@/lib/ads-connect";
import { open } from "@/lib/secrets";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient, currentUser } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { checkCampaign, parseCampaignInput, type AccountOption } from "@/lib/ads";
import type { FormState } from "./actions";
import { trashOne, withTrashed } from "@/lib/trash";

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
  if (!ws) return { error: "Only people on the team can add ad accounts." };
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
  return { ok: "Ad account added. Connect it to launch campaigns." };
}

export async function setSpendCap(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await editable(fd);
  if (!ws) return { error: "Only people on the team can change the ad cap." };
  const currency = s(fd, "currency", 3).toUpperCase();
  if (!isAdCurrency(currency)) return { error: "Pick a currency." };
  const minor = parseMoney(s(fd, "monthly_cap", 20), currency);
  if (!minor) return { error: "Enter the most you'll spend on ads in a month." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_ad_spend_cap", { ws: ws.id, cap_minor: minor, currency_in: currency });
  if (error) return { error: dbError(error.message, "We couldn't save the cap.") };
  refresh();
  return { ok: "Monthly limit saved." };
}

// ---------------------------------------------------------------------------
// Connected ad accounts (OAuth)
// ---------------------------------------------------------------------------

const ADS_PROVIDERS = { meta_ads: "meta", google_ads: "google" } as const;
type AdsProvider = keyof typeof ADS_PROVIDERS;
const ID = /^\d{5,20}$/;

async function adConnection(wsId: string, id: string) {
  if (!UUID.test(id)) return null;
  const supabase = await createClient();
  const { data } = await supabase.from("connections").select("id, provider, external_id, settings").eq("id", id).eq("workspace_id", wsId).maybeSingle();
  if (!data || !(data.provider in ADS_PROVIDERS)) return null;
  return { supabase, conn: data as { id: string; provider: AdsProvider; external_id: string; settings: Record<string, unknown> } };
}

async function adTokens(supabase: Awaited<ReturnType<typeof createClient>>, id: string): Promise<AdTokens | null> {
  const { data } = await supabase.rpc("connection_secret", { conn: id });
  if (!data) return null;
  try {
    return JSON.parse(open(String(data))) as AdTokens;
  } catch {
    return null;
  }
}

/** Asks the platform, with the connection's own sign-in, which accounts and pages it can use. */
async function discoverAdAccounts(
  conn: { provider: AdsProvider },
  tokens: AdTokens,
): Promise<{ settings: MetaConnectionSettings | GoogleConnectionSettings } | { error: string }> {
  try {
    if (conn.provider === "meta_ads") {
      if (!metaAdsConfigured() || !tokens.access_token) return { error: "Connecting Meta is coming soon." };
      const proof = await metaAppSecretProof(tokens.access_token, metaApp().appSecret);
      const d = await metaDiscover({ fetch: adsFetch, accessToken: tokens.access_token, appSecretProof: proof });
      return { settings: { adAccounts: d.adAccounts, pages: d.pages, discoveredAt: new Date().toISOString(), discoveryError: null } };
    }
    if (!googleAdsConfigured() || !tokens.refresh_token) return { error: "Connecting Google Ads is coming soon." };
    const app = googleAdsApp();
    const { accessToken } = await refreshGoogleAccessToken({ fetch: adsFetch, clientId: app.clientId, clientSecret: app.clientSecret, refreshToken: tokens.refresh_token });
    const customers = await googleDiscoverCustomers({ fetch: adsFetch, accessToken, developerToken: app.developerToken });
    return { settings: { customers, discoveredAt: new Date().toISOString(), discoveryError: null } };
  } catch (e) {
    return { error: `The platform said: ${adsErrorMessage(e)}` };
  }
}

/** Adds one of a connection's ad accounts to the workspace (or links an account already added by id). */
export async function addConnectedAdAccount(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await editable(fd);
  if (!ws) return { error: "Only people on the team can add ad accounts." };
  const found = await adConnection(ws.id, s(fd, "connection_id", 60));
  if (!found) return { error: "That connection is gone. Connect again." };
  const { supabase, conn } = found;
  const platform = ADS_PROVIDERS[conn.provider];
  const external = s(fd, "external_account_id", 40);
  // The account, page, pixel and Instagram ids are checked against a fresh list from the
  // platform (asked with the connection's own sign-in), not against stored or posted lists.
  const tokens = await adTokens(supabase, conn.id);
  if (!tokens) return { error: "The connection's sign-in couldn't be read. Connect again." };
  const discovered = await discoverAdAccounts(conn, tokens);
  if ("error" in discovered) return { error: discovered.error };

  let name: string;
  let currency: string;
  let timeZone: string;
  const settings: Record<string, string> = {};
  if (platform === "meta") {
    const cs = discovered.settings as MetaConnectionSettings;
    const acc = (cs.adAccounts ?? []).find((a: MetaAdAccount) => a.id === external);
    if (!acc) return { error: "That ad account isn't on this connection any more. Refresh the list." };
    if (acc.status !== 1) return { error: "Meta says this ad account can't run ads right now (it's disabled, unsettled or under review)." };
    const page = s(fd, "page_id", 40);
    if (!ID.test(page) || !(cs.pages ?? []).some((p) => p.id === page)) return { error: "Pick the Facebook Page the ads will run as." };
    settings.page_id = page;
    const pixel = s(fd, "pixel_id", 40);
    if (pixel && (!ID.test(pixel) || !acc.pixels.some((p) => p.id === pixel))) return { error: "Pick a pixel from the list." };
    if (pixel) settings.pixel_id = pixel;
    const ig = s(fd, "instagram_user_id", 40);
    if (ig && (!ID.test(ig) || !acc.instagramAccounts.some((a) => a.id === ig))) return { error: "Pick an Instagram account from the list." };
    if (ig) settings.instagram_user_id = ig;
    ({ name, currency, timeZone } = acc);
  } else {
    const cs = discovered.settings as GoogleConnectionSettings;
    const acc = (cs.customers ?? []).find((c: GoogleAdsCustomer) => c.id === external);
    if (!acc) return { error: "That account isn't on this connection any more. Refresh the list." };
    if (acc.loginCustomerId) settings.login_customer_id = acc.loginCustomerId;
    ({ name, currency, timeZone } = acc);
  }
  if (!isAdCurrency(currency)) return { error: `climbOS can't run ads in ${currency || "this account's currency"} yet.` };

  const { data: existing } = await supabase
    .from("ad_accounts")
    .select("id, currency")
    .eq("workspace_id", ws.id)
    .eq("platform", platform)
    .eq("external_account_id", external)
    .maybeSingle();
  if (existing) {
    if (existing.currency !== currency) return { error: `This account was added by hand in ${existing.currency}, but it bills in ${currency}. Remove it and add it again.` };
    const { error } = await supabase.from("ad_accounts").update({ connection_id: conn.id, settings, time_zone: timeZone, status: "active" }).eq("id", existing.id);
    if (error) return { error: dbError(error.message, "We couldn't link the ad account.") };
    refresh();
    return { ok: "Linked. Launches on this account now go to the platform once you approve them." };
  }
  const user = await currentUser();
  const { error } = await supabase.from("ad_accounts").insert({
    workspace_id: ws.id,
    platform,
    connection_id: conn.id,
    external_account_id: external,
    name: name.slice(0, 120) || (platform === "google" ? "Google Ads" : "Meta ads"),
    currency,
    time_zone: timeZone,
    settings,
    created_by: user?.id ?? null,
  });
  if (error) return { error: dbError(error.message, "We couldn't add the ad account.") };
  refresh();
  return { ok: "Ad account added. Nothing runs until you approve a campaign." };
}

/** Asks the platform again which ad accounts (and Pages, pixels) the connection can use. */
export async function refreshAdConnection(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await editable(fd);
  if (!ws) return { error: "Only people on the team can refresh connections." };
  const found = await adConnection(ws.id, s(fd, "id", 60));
  if (!found) return { error: "Connection not found." };
  const { supabase, conn } = found;
  const tokens = await adTokens(supabase, conn.id);
  if (!tokens) return { error: "The connection's sign-in couldn't be read. Connect again." };
  const discovered = await discoverAdAccounts(conn, tokens);
  if ("error" in discovered) return { error: discovered.error };
  const settings = discovered.settings;
  const { error } = await supabase.rpc("set_connection_settings", { conn: conn.id, settings: { ...conn.settings, ...settings } });
  if (error) return { error: "We couldn't save the new list." };
  refresh();
  return { ok: "List updated." };
}

/**
 * Disconnects an ad connection: revokes climbOS's access at the platform when
 * no other climbOS connection uses the same sign-in, then deletes the stored
 * tokens. Its ad accounts stay, as dry runs. The database refuses while a
 * campaign on it is approved or live.
 */
export async function disconnectAdConnection(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await editable(fd);
  if (!ws) return { error: "Only people on the team can disconnect." };
  const found = await adConnection(ws.id, s(fd, "id", 60));
  if (!found) return { error: "Connection not found." };
  const { supabase, conn } = found;
  const platform = ADS_PROVIDERS[conn.provider];

  const { data: accounts } = await supabase.from("ad_accounts").select("id").eq("connection_id", conn.id);
  const ids = (accounts ?? []).map((a) => a.id as string);
  if (ids.length) {
    const { count } = await supabase.from("ad_campaign_drafts").select("id", { count: "exact", head: true }).in("ad_account_id", ids).in("status", ["approved", "live"]);
    if (count) return { error: "Pause or end live ad campaigns on this connection before disconnecting it." };
  }

  // Revoking at Meta or Google ends the grant for that person everywhere, so
  // only revoke when no other climbOS connection relies on the same sign-in.
  let revoked = false;
  const admin = createAdminClient();
  if (admin) {
    const providers = platform === "meta" ? ["meta_ads"] : ["google_ads", "google"];
    const { count } = await admin
      .from("connections")
      .select("id", { count: "exact", head: true })
      .in("provider", providers)
      .eq("external_id", conn.external_id)
      .neq("id", conn.id);
    if (count === 0) {
      const tokens = await adTokens(supabase, conn.id);
      try {
        if (platform === "meta" && tokens?.access_token) {
          const proof = metaAdsConfigured() ? await metaAppSecretProof(tokens.access_token, metaApp().appSecret) : undefined;
          await metaRevoke({ fetch: adsFetch, accessToken: tokens.access_token, appSecretProof: proof });
          revoked = true;
        } else if (platform === "google" && tokens?.refresh_token) {
          await googleRevoke({ fetch: adsFetch, token: tokens.refresh_token });
          revoked = true;
        }
      } catch (e) {
        console.error("[ads] revoke failed", adsErrorMessage(e));
      }
    }
  }

  const { error } = await supabase.from("connections").delete().eq("id", conn.id);
  if (error) return { error: dbError(error.message, "We couldn't remove the connection. Please try again.") };
  refresh();
  const where = platform === "meta" ? "Meta" : "Google";
  return {
    ok: revoked
      ? `Disconnected, and climbOS's access was removed at ${where}. Its ad accounts stay listed, but nothing launches until you connect again.`
      : `Disconnected. Its ad accounts stay listed, but nothing launches until you connect again. To remove climbOS's access completely, also remove it in your ${where} account settings.`,
  };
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
  if (!ws) return { error: "Only people on the team can build campaigns." };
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

  // Special ad categories: every answer is required and part of what the owner approves.
  // climbOS can't run these ads yet, so "yes" stops here (the database refuses it too).
  const special: Record<string, "yes" | "no"> = {};
  for (const key of ["housing", "employment", "credit", "social_issues"]) {
    const v = s(fd, `special_${key}`, 3);
    if (v !== "yes" && v !== "no") return { error: "Answer the special ad category questions first." };
    special[key] = v;
  }
  if (Object.values(special).includes("yes")) {
    return { error: "climbOS can't run housing, employment, credit, or social issue and political ads yet." };
  }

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
    special_categories: special,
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
  return { ok: request ? "Sent for approval. Nothing runs until it's approved in Approvals." : "Saved." };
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
  if (!ws || !UUID.test(id)) return { error: "Only people on the team can resume campaigns." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("request_ad_resume", { campaign: id });
  if (error) return { error: dbError(error.message, "We couldn't resume it.") };
  refresh();
  return { ok: "Resuming within a few minutes." };
}

export async function changeBudget(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await editable(fd);
  const id = s(fd, "id", 60);
  if (!ws || !UUID.test(id)) return { error: "Only people on the team can change budgets." };
  const currency = s(fd, "currency", 3);
  const daily = parseMoney(s(fd, "daily", 20), currency);
  const cap = parseMoney(s(fd, "cap", 20), currency);
  if (!daily || !cap) return { error: "Enter a daily budget and a total cap." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("request_ad_budget_change", { campaign: id, daily, cap });
  if (error) return { error: dbError(error.message, "We couldn't change the budget.") };
  refresh();
  return { ok: data ? "Raising spend needs approval. It's waiting in Approvals." : "Lowered. climbOS updates the platform within the hour." };
}

export async function deleteCampaign(fd: FormData): Promise<void> {
  const ws = await editable(fd);
  const id = s(fd, "id", 60);
  if (!ws || !UUID.test(id)) return;
  const supabase = await createClient();
  // Campaigns that never launched, to the Trash for 30 days (migration 20261226500400).
  const item = await trashOne(supabase, ws.id, "ad_draft", id);
  if (item) redirect(withTrashed(`/app/${ws.slug}/ads`, item));
}
