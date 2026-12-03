// The assistant's shared types: what the window sends for one model step,
// what comes back, and the tool classes every runtime agrees on.

import type { TokenUsage } from "../ai/data";

/**
 * What a tool needs before it runs (owner decision 2026-12-01: "always ask first"):
 * - none: reads, navigation and drafts that change nothing outside climbOS;
 * - send: sending or publishing anything (including asking for a send's approval);
 * - spend: money: paid lookups, cloud AI beyond the chat itself;
 * - delete_merge: deleting or merging records;
 * - settings: changing any setting.
 */
export type ConfirmClass = "none" | "send" | "spend" | "delete_merge" | "settings";

export const CONFIRM_CLASSES: readonly ConfirmClass[] = ["none", "send", "spend", "delete_merge", "settings"];

/** What the confirmation card says each class is about. */
export const CONFIRM_LABEL: Record<Exclude<ConfirmClass, "none">, string> = {
  send: "This sends or publishes",
  spend: "This spends money",
  delete_merge: "This deletes or merges records",
  settings: "This changes a setting",
};

/** Team roles (migration 20261201060000): Owner, Admin, Member. */
export type AssistantRole = "owner" | "admin" | "member";

const RANK: Record<AssistantRole, number> = { member: 0, admin: 1, owner: 2 };

/** Whether `role` may use something that needs `needs`. */
export const roleAllows = (role: AssistantRole, needs: AssistantRole) => RANK[role] >= RANK[needs];

/** A tool as the model sees it: no code, only its name, words and input schema. */
export type ToolSpecWire = { name: string; description: string; parameters: Record<string, unknown> };

export type ToolCallWire = { id: string; name: string; input: unknown };

/** The conversation as sent for one step (already masked by the window). */
export type WireMessage =
  | { role: "user"; text: string }
  | { role: "assistant"; text: string; toolCalls?: ToolCallWire[]; replay?: StepReplay }
  | { role: "tool"; results: { id: string; name: string; output: string }[] };

/**
 * What the provider needs back unchanged on the next step of the same turn (Gemini's parts with their
 * thoughtSignature, Anthropic's signed thinking blocks, OpenRouter's reasoning_details), stamped with the provider
 * and model it came from. Opaque to the window: kept on the wire message as the step returned it.
 */
export type StepReplay = { provider: string; model: string; [k: string]: unknown };

export type StepRequest = {
  messages: WireMessage[];
  tools: ToolSpecWire[];
  /** What is on screen: route, record, selection and visible ids (masked, untrusted). */
  page?: string | null;
  /** The person's team role, for the prompt only (the window and the actions enforce it). */
  role?: AssistantRole | null;
};

export type StepResult = {
  text: string;
  toolCalls: ToolCallWire[];
  finishReason: string;
  usage: TokenUsage;
  /** What this step cost in US dollars, at the model's list price. */
  costUsd: number;
  provider: string;
  model: string;
  /** Sent back on the next step's assistant message (see StepReplay); absent when the provider needs nothing. */
  replay?: StepReplay | null;
  /** This Mac's local model answered (text only) because the cloud couldn't. */
  local?: boolean;
};

/** The step endpoints' answer once a step ends. */
export type StepAnswer = { ok: true; result: StepResult; runId: string | null } | { ok: false; error: string };
