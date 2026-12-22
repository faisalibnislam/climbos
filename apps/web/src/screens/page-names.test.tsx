// climbOS's own pages have addresses that mean nothing to a reader. The screens say in words what each page was.
import { expect, test, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import raw from "@climbos/engine/shared/examples.json" with { type: "json" };
import { completed, overview, type Run, type SubjectType } from "@climbos/engine";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/call", () => ({ useData: () => ({ data: undefined, error: undefined }), useAct: () => ({ busy: false, error: null, act: async () => true }), call: async () => null, refresh: () => {} }));
vi.mock("./app", async (original) => ({ ...(await original<object>()), useApp: () => ({ team: "t1", role: "member", me: { staff: false } }) }));
const { Replay } = await import("./report"), { LiveDetail } = await import("./live");

const base = (raw as unknown as { run: Run }).run, one = completed(base)[0]!, HOST = "https://scene.climbos.invalid";
const at = (type: SubjectType | undefined, path: string, over: object = {}): Run => ({ ...base, setup: { ...base.setup, subject: type && { type, title: "Larkfield", files: [], fields: {} } }, visits: [{ ...one, steps: [{ ...one.steps[0]!, index: 0, url: HOST + path, pageTitle: "" }], ...over }] }) as Run;
const text = (el: React.ReactElement) => renderToStaticMarkup(el).replace(/<!-- -->/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const NAMES = [["socialPost", "/own/like", "Liked it"], ["profile", "/follow", "Followed it"], ["prototype", "/s/2", "Screen 2"], ["newsletter", "/email/reply", "Started a reply"], ["searchAd", "/result/2", "Another result"], ["banner", "/", "The article"]] as const;

test.each(NAMES)("%s: the replay and the live screen name the page", (type, path, says) => {
  const replay = text(<Replay run={at(type, path)} id="u" visitor={null} step={0} go={() => {}} />);
  const live = text(<LiveDetail run={at(type, path, { status: { browsing: {} } })} info={{ uuid: "u", date: 0 } as never} />);
  for (const out of [replay, live]) { expect(out).toContain(` ${says} `); expect(out).not.toContain("climbos.invalid"); }
});
test("a website's step keeps its address", () => {
  expect(text(<Replay run={at(undefined, "/pricing")} id="u" visitor={null} step={0} go={() => {}} />)).toContain(`${HOST}/pricing`);
});
test("the figures the app shows name them too", () => {
  const run = at("socialPost", "/own/like"), out = overview({ ...run, visits: [{ ...run.visits[0]!, steps: ["/", "/own/like"].map((p, index) => ({ ...run.visits[0]!.steps[0]!, index, url: HOST + p })) }] });
  expect(out).toContain("<b>Liked it</b>");
  expect(out).not.toContain("/own/like");
});
