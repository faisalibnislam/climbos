import type { Crons, HttpRouter } from "convex/server";
import type { Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";

export type Plug = {
  /** Public addresses, such as webhooks and unsubscribe links. Each checks who is calling itself. */ doors: (http: HttpRouter) => void;
  /** Timed jobs. */ clocks: (crons: Crons) => void;
  /** Each deletes up to 300 rows of the team and answers how many it deleted. Called until every one answers 0. */ erase: ((ctx: MutationCtx, team: Id<"teams">) => Promise<number>)[];
};
