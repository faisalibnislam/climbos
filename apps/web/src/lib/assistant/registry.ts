// The assistant's tool registry (owner decision 2026-12-01: "it should be
// able to do everything I can do manually, within the person's own role").
//
// Each tool is one entry: a name, what it does in words the model reads, a
// zod input schema, the team role it needs, its confirmation class (none,
// send, spend, delete_merge, settings) and `run`, which calls the existing
// server action, RPC or engine endpoint as the signed-in person. No business
// logic lives here: the actions keep their own checks (roles, limits,
// row-level security), so the server refuses whatever the person couldn't do
// by hand, and the registry refuses it first with a clear message.
//
// Adding a feature's tool when it lands is one `defineTool` entry in
// tools.ts (or its own file listed there).

import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { roleAllows, type AssistantRole, type ConfirmClass, type ToolSpecWire } from "@climbos/plan/assistant";
import type { PageContext } from "./page-context";

export type ToolProgress = {
  /** What is happening ("Enriching 12 companies"). */
  label: string;
  /** A second line: the current stage. */
  detail?: string | null;
  /** 0–100 when known; null shows a moving bar. */
  percent?: number | null;
  /** What is slow, when something is ("Hunter is answering slowly"). */
  slow?: string | null;
};

export type ToolCtx = {
  slug: string;
  workspaceId: string;
  role: AssistantRole;
  userId: string | null;
  /** The signed-in person's own client (row-level security applies). */
  supabase: SupabaseClient;
  /** The Mac app's window (engine endpoints available) rather than the website. */
  desktop: boolean;
  navigate(href: string): void;
  page: PageContext;
  progress(p: ToolProgress | null): void;
  signal?: AbortSignal;
  /**
   * Reloads every view showing data (the page's loaders and views with their own state). The session calls it after
   * a tool that changed data, after Confirm and after Undo; tools call it when a job they handed back ends.
   */
  refresh?: () => void;
};

/** What the confirmation card shows: exactly what will happen. */
export type Confirmation = {
  title: string;
  /** One line per thing that changes. */
  lines: string[];
  /** Money, when it spends any ("About 40 Hunter lookups from this month's 500"). */
  cost?: string | null;
  /** Shown when it can't be undone. */
  irreversible?: boolean;
  /** The confirm button's label ("Merge 12 pairs"). */
  confirmLabel?: string;
};

/** How to take a finished action back, when the action itself can be undone. */
export type UndoPlan = { label: string; run: (ctx: ToolCtx) => Promise<{ ok: true; summary: string } | { ok: false; error: string }> };

export type ToolOutcome =
  | { ok: true; summary: string; data?: unknown; undo?: UndoPlan; link?: { href: string; label: string } }
  | { ok: false; error: string };

export type AssistantTool<S extends z.ZodType = z.ZodType> = {
  name: string;
  /** For the model: what it does and when to use it. */
  description: string;
  input: S;
  /** The least team role that may use it. */
  role: AssistantRole;
  /** What it needs before it runs; a function when it depends on the input (a paid run spends, a free one doesn't). */
  confirm: ConfirmClass | ((input: z.infer<S>) => ConfirmClass);
  /** "read" tools look things up; "act" tools change something and are written to the audit log. */
  kind: "read" | "act";
  /** Only in the Mac app (engine endpoints). */
  desktopOnly?: boolean;
  /** The confirmation card, for every input that needs one. May look things up (a dry run, the current value). */
  describe?: (input: z.infer<S>, ctx: ToolCtx) => Promise<Confirmation> | Confirmation;
  run: (input: z.infer<S>, ctx: ToolCtx) => Promise<ToolOutcome>;
};

export function defineTool<S extends z.ZodType>(t: AssistantTool<S>): AssistantTool<S> {
  return t;
}

export type Registry = ReadonlyMap<string, AssistantTool>;

export function registry(tools: readonly AssistantTool[]): Registry {
  const map = new Map<string, AssistantTool>();
  for (const t of tools) {
    if (map.has(t.name)) throw new Error(`Two assistant tools are called ${t.name}.`);
    map.set(t.name, t);
  }
  return map;
}

export const confirmClassOf = (tool: AssistantTool, input: unknown): ConfirmClass => (typeof tool.confirm === "function" ? tool.confirm(input as never) : tool.confirm);

/** Whether this tool is offered at all here (role and runtime). */
export const offered = (tool: AssistantTool, role: AssistantRole, desktop: boolean) => roleAllows(role, tool.role) && (desktop || !tool.desktopOnly);

/** The tools the model is offered: only those this person's role may use in this runtime. */
export function toolSpecs(reg: Registry, role: AssistantRole, desktop: boolean): ToolSpecWire[] {
  const out: ToolSpecWire[] = [];
  for (const t of reg.values()) {
    if (!offered(t, role, desktop)) continue;
    const schema = z.toJSONSchema(t.input, { target: "draft-7", unrepresentable: "any" }) as Record<string, unknown>;
    delete schema.$schema;
    out.push({ name: t.name, description: t.description, parameters: schema });
  }
  return out;
}

export const ROLE_LABEL: Record<AssistantRole, string> = { owner: "Owner", admin: "Admin", member: "Member" };

/** The refusal for a tool above the person's role (the model is never offered it, but may still name it). */
export function roleRefusal(tool: AssistantTool, role: AssistantRole): string {
  return `Your role (${ROLE_LABEL[role]}) can't do that: it needs an ${tool.role === "owner" ? "Owner" : "Owner or Admin"}. Nothing was changed.`;
}
