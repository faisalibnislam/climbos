// What the Design council's screens ask of the server, until the server's own actions are here. To join them: delete this file and point `Calls` in call.ts back at the server's.
import type { Clash, CouncilAdvice, CouncilAsk, CouncilCompared, CouncilMaterial, CouncilReply, MemberId, MemberTake, Verdict } from "@climbos/engine/council-parts";
import type { MarkAs, PointTally } from "@climbos/engine/review-parts";
import type { Calls as Real } from "@/server/actions";
import type { LinkSettings } from "@/screens/report-sharing";

type Team = Real["teams.get"]["args"]["team"];
type One = { team: Team; uuid: string };
type Status = "new" | "working" | "done" | "stopped";
type DoorsNow = Real["doors.list"]["result"];
export type CouncilNow = { step: "opening" | "walking" | "judging" | "replying" | "concluding"; device?: "desktop" | "phone"; /** Which step of a walk, or how many have judged. */ at?: number; of?: number; /** Who is at it. */ member?: MemberId[]; /** What is happening, as a sentence. */ words: string };
/** `owner` is a person's id, as in `teams.get`. A point can have an owner and no mark. */
export type CouncilMark = { as?: MarkAs; note?: string; /** Who marked it, by name. */ by: string | null; at: number; owner?: string | null };
export type CouncilQuestion = { id: string; member: MemberId; point: number | null; question: string; /** Null while it is being answered. */ answer: string | null; by: string | null; at: number };
export type CouncilStored = {
  uuid: string; title: string; status: Status; error: string | null; date: number; by: string | null; host: string | null; project: string | null; mayDelete: boolean;
  ask: CouncilAsk; members: MemberId[]; takes: MemberTake[]; advice: CouncilAdvice | null; clash: Clash | null; replies: CouncilReply[]; compared: CouncilCompared | null;
  /** Null until something was opened. While a walk goes on it holds the steps so far. */ material: CouncilMaterial | null; /** The pictures that are there, by name: S1 and so on, and R1 to R3 for rivals. */ shots: string[]; /** Null when nobody is at it. */ now: CouncilNow | null;
  /** The review it follows. */ follows: { uuid: string; title: string; date: number; closed: number; there: boolean } | null;
  marks: Record<string, CouncilMark>; useful: Record<string, boolean>; questions: CouncilQuestion[]; share: { share: string; host: string | null; access: LinkSettings } | null;
};
export type CouncilRow = { uuid: string; title: string; kind: CouncilAsk["kind"]; host: string | null; project: string | null; status: Status; members: MemberId[]; answered: number; verdict: Verdict | null; first: string | null; points: PointTally | null; by: string | null; createdAt: number; mayDelete: boolean };

export type CouncilCalls = {
  "council.cost": { args: { team: Team; ask: CouncilAsk; members: MemberId[] }; result: { credits: number; seconds: [number, number] } };
  "council.start": { args: One & { ask: CouncilAsk; members: MemberId[]; /** A project's key or a new name, for what has no address of its own. */ host?: string; pictures?: string[] }; result: { uuid: string } };
  "council.again": { args: One & { without?: true }; result: null };
  "council.stop": { args: One; result: null };
  "council.askCost": { args: One; result: { credits: number } };
  "council.ask": { args: One & { /** The question's own number, so that asking again after a failure isn't a second question. */ id: string; member: MemberId; point?: number; question: string }; result: { answer: string } };
  "council.fix": { args: One & { points?: string[] }; result: { text: string } };
  /** Starts the review after this one. `next` is its own number, and `pictures` are the new ones of a review of pictures. */
  "council.next": { args: One & { next: string; pictures?: string[] }; result: { uuid: string } };
  "council.list": { args: { team: Team; host?: string; cursor?: string }; result: { reviews: CouncilRow[]; cursor: string | null } };
  "council.get": { args: One; result: CouncilStored };
  "council.rename": { args: One & { title: string }; result: null };
  "council.remove": { args: One; result: null };
  "council.share": { args: One & { on: boolean }; result: { share: string | null; host: string | null } };
  "council.mark": { args: One & { member: MemberId; point: number; as?: MarkAs | null; note?: string; owner?: string | null }; result: PointTally };
  "council.useful": { args: One & { member: MemberId; point: number; useful: boolean | null }; result: null };
  // The door of the council beside the others.
  "doors.list": { args: Real["doors.list"]["args"]; result: Omit<DoorsNow, "all" | "teams"> & { all: DoorsNow["all"] & { council: boolean }; teams: (DoorsNow["teams"][number] & { council: boolean })[] } };
  "doors.setAll": { args: { door: Real["doors.setAll"]["args"]["door"] | "council"; open: boolean }; result: null };
  "doors.setTeam": { args: { team: Real["doors.setTeam"]["args"]["team"]; door: Real["doors.setTeam"]["args"]["door"] | "council"; open: boolean }; result: null };
};
export type WithCouncil = Omit<Real, keyof CouncilCalls> & CouncilCalls;
