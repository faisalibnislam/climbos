"use server";

import { refresh } from "next/cache";
import { blocklistsProblem, type BlocklistConfig } from "@climbos/outreach";
import type { FormState } from "@/app/actions";
import { seal } from "@/lib/secrets";
import { createClient, currentUser } from "@/lib/supabase/server";

// Staff actions for the outreach engine: the warm-up switch (off until the
// owner's legal review), seed mailboxes (warm-up partners, placement tests,
// DMARC reports) and which DNS blocklists are checked. Each calls a database
// function that checks the caller is a platform owner and writes the
// platform audit log. Seed passwords are sealed here and never shown again.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const READABLE = new Set(["42501", "P0001", "P0002", "22023", "23505", "23514"]);
const PURPOSES = ["warmup", "placement", "dmarc"] as const;
const text = (fd: FormData, key: string, max = 500) => String(fd.get(key) ?? "").trim().slice(0, max);

async function run(fn: string, args: Record<string, unknown>, ok: string): Promise<FormState> {
  if (!(await currentUser())) return { error: "Sign in first." };
  const supabase = await createClient();
  const { error } = await supabase.rpc(fn, args);
  if (error) return { error: error.code && READABLE.has(error.code) ? error.message : "That didn't work. Please try again." };
  refresh();
  return { ok };
}

const purposesOf = (fd: FormData) => PURPOSES.filter((p) => fd.get(`purpose_${p}`) === "on");

export async function setWarmupSwitch(_: FormState, fd: FormData): Promise<FormState> {
  const on = fd.get("enabled") === "on";
  return run("admin_set_outreach_warmup", { enabled_in: on }, on ? "Warm-up is on. Owners can now opt their mailboxes in." : "Warm-up is off. No warm-up email goes out.");
}

/** A Yahoo (or other IMAP) seed with an app password. Gmail and Outlook seeds connect with one click instead. */
export async function addImapSeed(_: FormState, fd: FormData): Promise<FormState> {
  const address = text(fd, "address", 320).toLowerCase();
  const password = text(fd, "password", 200);
  const purposes = purposesOf(fd);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address)) return { error: "Enter the mailbox's address." };
  if (password.length < 8) return { error: "Enter the mailbox's app password." };
  if (!purposes.length) return { error: "Pick what the mailbox is for." };
  let secret: string;
  try {
    secret = seal(JSON.stringify({ password }));
  } catch {
    return { error: "CONNECTIONS_KEY isn't set on the web app, so the password can't be saved." };
  }
  return run("admin_save_seed_mailbox", { provider_in: "yahoo", address_in: address, purposes_in: purposes, auth_in: "imap", secret_in: secret, scopes_in: [] }, `Added ${address}.`);
}

export async function updateSeed(_: FormState, fd: FormData): Promise<FormState> {
  const id = text(fd, "id", 40);
  if (!UUID.test(id)) return { error: "Seed mailbox not found." };
  const cap = Number(text(fd, "daily_cap", 4));
  return run("admin_set_seed_mailbox", { seed: id, status_in: fd.get("active") === "on" ? "active" : "paused", purposes_in: purposesOf(fd), daily_cap_in: Number.isInteger(cap) ? cap : 40 }, "Saved.");
}

export async function removeSeed(_: FormState, fd: FormData): Promise<FormState> {
  const id = text(fd, "id", 40);
  if (!UUID.test(id)) return { error: "Seed mailbox not found." };
  return run("admin_remove_seed_mailbox", { seed: id }, "Removed.");
}

/** Switches lists on or off, or adds one. Every list must link its terms (only lists whose terms allow commercial lookups may be on). */
export async function saveBlocklists(_: FormState, fd: FormData): Promise<FormState> {
  let lists: BlocklistConfig[];
  try {
    lists = JSON.parse(text(fd, "current", 20000)) as BlocklistConfig[];
  } catch {
    return { error: "The list couldn't be read. Reload the page." };
  }
  lists = lists.map((l) => ({ ...l, enabled: fd.get(`on_${l.id}`) === "on" }));
  const id = text(fd, "new_id", 40);
  if (id) {
    lists.push({
      id,
      name: text(fd, "new_name", 60),
      kind: text(fd, "new_kind", 10) === "ip" ? "ip" : "domain",
      zone: text(fd, "new_zone", 200).toLowerCase(),
      enabled: false,
      terms_url: text(fd, "new_terms", 300),
      terms_checked: new Date().toISOString().slice(0, 10),
      removal_url: text(fd, "new_removal", 300) || null,
    });
  }
  const problem = blocklistsProblem(lists);
  if (problem) return { error: problem };
  return run("admin_set_outreach_blocklists", { lists }, id ? "Added. Switch it on once you've read its terms." : "Saved.");
}
