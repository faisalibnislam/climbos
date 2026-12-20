import "server-only";
import type { Args } from "@climbos/cloud/client";
import { z } from "zod";
import type * as api from "../api";

type TeamId = Args<"web", "teams.get">["team"];
export type Worker = api.Who & { team: TeamId; signal: AbortSignal; /** Dollars left for someone who works alone. */ left?: number; /** The person's time zone, such as Europe/Berlin. */ zone?: string };
/** What a person reads before they say yes. Made here from the real values, never from the model's words. */
export type Ask = { title: string; /** What happens. */ lines: string[]; /** Who gets it, when someone does. */ to?: string; /** Left out when it's free. */ cost?: string; button: string; danger?: boolean };
/** read: changes nothing. change: small and easy to undo. big: spends, sends, shares, deletes or changes the team. */
type Kind = "read" | "change" | "big";
export type Tool = {
  name: string; title: string; description: string; kind: Kind; input: z.ZodRawShape;
  /** Reaches the open internet, such as a website or a mail server. */ outside?: boolean; /** Can't be undone. */ destroys?: boolean;
  /** Dollars it may use at most. A big tool with a price may also be used by someone working alone. Without one it waits for a person. */
  price?: (w: Worker, a: never) => Promise<number>;
  ask?: (w: Worker, a: never) => Promise<Ask>;
  run: (w: Worker, a: never) => Promise<unknown>;
};
/** Keeps the input's type between its description and the work. */
export function tool<S extends z.ZodRawShape>(t: Omit<Tool, "input" | "price" | "ask" | "run"> & { input: S; price?: (w: Worker, a: z.infer<z.ZodObject<S>>) => Promise<number>; ask?: (w: Worker, a: z.infer<z.ZodObject<S>>) => Promise<Ask>; run: (w: Worker, a: z.infer<z.ZodObject<S>>) => Promise<unknown> }): Tool { return t as unknown as Tool; }
