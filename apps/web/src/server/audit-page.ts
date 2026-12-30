// What the two pages behind the links of a team's audit emails share: whose address they are opened at, and whose look they carry.
import "server-only";
import type { Result } from "@climbos/cloud/client";
import { plainPage } from "@/lib/plain-page";
import { brandOf } from "./report";

/** The team's own address this was asked at, or null on climbOS's. Set by proxy.ts, which drops any sent from outside. */
export const hostIn = (request: Request) => request.headers.get("x-report-host");
type Whose = NonNullable<Result<"web", "intake.hears">>;
/** A page in the team's name and color, and in its whole look when it has one. */
export const pageOf = async (team: Whose, title: string, body: string, working = false) => plainPage(title, body, { from: team.company, color: team.color, brand: team.brand?.look ? await brandOf(team.brand) : null, working });
