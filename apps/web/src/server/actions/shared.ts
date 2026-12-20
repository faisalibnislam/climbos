import "server-only";
import type { Args } from "@climbos/cloud/client";
import { CloudError } from "../cloud";

export type Ask = { token: string | null; request: Request };
export const signedIn = (a: Ask): string => a.token ?? (() => { throw new CloudError("signed_out", "Sign in to continue."); })();
export type Team = Args<"web", "teams.get">["team"];
