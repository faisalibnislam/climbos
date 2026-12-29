// What one desk tool brings to the web server. Starting, keeping, charging, sharing, files, the API and chat apps are the same for all of them (server/works.ts and works-api.ts), so a tool is one of these and nothing else.
import "server-only";
import type { z } from "zod";
import type { Brain, ModelUse, PageOptions } from "@climbos/engine";

/** What the form, the API or a chat app sent. Nothing in it has been looked at yet. */
export type Given = Record<string, unknown>;
/** A finished one, as its page, its file and a program get it. `choices` is what somebody chose in it. */
export type Made<Ask, Material, Body> = { title: string; ask: Ask; material: Material; body: Body; choices: unknown; date: number };
/** `Ask` is what somebody asked, `Material` what the tool reads and `Body` what comes out. Each is kept as JSON. The project's business brief is in the ask as `brief`, in words, for a tool that reads it. */
export type Desk<Ask extends object, Material, Body> = {
  /**
   * Reads what was sent, or throws a CloudError with a sentence for people. `material` is there when nothing has to be fetched for it, and `host` when the tool knows itself which website it is about.
   * Personal details that don't belong here are taken out now, before anything is kept.
   */
  read(given: Given): { ask: Ask; title: string; material?: Material; host?: string };
  /** The line in Spending. What was pasted stays out of it. */
  label(ask: Ask, material: Material): string;
  /** How many letters it will read, for the price. */
  letters(ask: Ask, material?: Material): number;
  /** What Claude likely costs for this many letters, in dollars, and in how many requests. */
  cost(use: ModelUse, letters: number): { dollars: number; requests: number };
  /** Fetches what it reads, such as web pages. It is kept, so another try doesn't fetch it again. Only for a tool whose `read` gives no material. */
  gather?(ask: Ask, signal: AbortSignal, team: string): Promise<Material>;
  /** The work itself. A chat app may do it as well (chat-held.ts), one answer after another: then it runs from the start each time and has to ask the same, so nothing in it may be by chance, by the clock or fetched. That belongs in `gather`. */
  run(o: { brain: Brain; use: ModelUse; ask: Ask; material: Material; signal: AbortSignal; /** When it was started, for a tool that has to know the day. */ now: number }): Promise<Body>;
  /** What the lists say of it, in a line. */
  first(body: Body): string;
  /** The result as one page, for a file, a PDF and a shared link. */
  html(made: Made<Ask, Material, Body>, o: PageOptions): string;
  /** The result for a program: never the brief, and never what was pasted. */
  told(made: Made<Ask, Material, Body>): object;
  /** It reads the project's business brief, unless somebody leaves it out. */
  brief?: true;
  /** For chat apps: when to use it, and the fields it takes. All are optional, since the tools share one list of them. */
  says: string;
  fields: Record<string, z.ZodOptional>;
};
/** The registry holds desks of every kind, and each only ever gets back what it made itself. */
export type AnyDesk = Desk<{ brief?: string }, unknown, unknown>;
export const desk = <Ask extends object, Material, Body>(d: Desk<Ask, Material, Body>): AnyDesk => d as unknown as AnyDesk;
