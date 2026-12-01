"use server";

// Common Crawl's link rank file on this computer (Admin › Settings › Free
// data sources). Downloading it is an Owner or Admin's explicit choice: 2.5 GB
// down, about 1.2 GB kept. Nothing else starts the download; until it's here
// rank lookups return nothing.

import { refresh } from "next/cache";
import { sharedRankStore, SITE_METRIC_SETTINGS, type RankStatus } from "@climbos/seo";
import type { FormState } from "@/app/actions";
import { adminRole } from "@/lib/admin";
import { expireAfterAdminWrite } from "@/lib/platform-cache";
import { createClient } from "@/lib/supabase/server";

export type RankFileState = { available: boolean; status: RankStatus };

/** Where the rank file stands on this computer (polled while it downloads). */
export async function rankFileState(): Promise<RankFileState> {
  if (!(await adminRole())) return { available: false, status: { state: "missing" } };
  const store = sharedRankStore();
  return { available: store.enabled, status: await store.status() };
}

async function setRanksSwitch(on: boolean): Promise<string | null> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("admin_set_setting", { key_in: SITE_METRIC_SETTINGS.ranks, value_in: on });
  if (error) return "Couldn't change the setting.";
  expireAfterAdminWrite("admin_set_setting");
  return null;
}

/** Starts the download and indexing in the background and turns link ranks on (ranks show once the index is ready). */
export async function downloadRankFile(): Promise<FormState> {
  if (!(await adminRole())) return { error: "Only an Owner or Admin can download the rank file." };
  const store = sharedRankStore();
  if (!store.enabled) return { error: "Link ranks are kept on the computer, so they're only in the Mac app." };
  const failed = await setRanksSwitch(true);
  if (failed) return { error: failed };
  void store.download().catch(() => undefined); // progress and failures go to the status file the control reads
  refresh();
  return { ok: "Downloading" };
}

/** Deletes the rank file's index and turns link ranks off. */
export async function removeRankFile(): Promise<FormState> {
  if (!(await adminRole())) return { error: "Only an Owner or Admin can remove the rank file." };
  try {
    await sharedRankStore().remove();
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Couldn't remove it." };
  }
  const failed = await setRanksSwitch(false);
  if (failed) return { error: failed };
  refresh();
  return { ok: "Removed" };
}
