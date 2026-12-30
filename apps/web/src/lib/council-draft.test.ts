// @vitest-environment happy-dom
// The form of a design review: what comes back into it, and that nothing of somebody who signed out is kept again.
import { beforeEach, expect, test, vi } from "vitest";
import type { CouncilAsk } from "@climbos/engine/council-parts";
import { addToCouncil, councilDraft, councilDraftOf, councilPictures } from "./council-draft";
import { forgetWorks } from "./works-kept";

const ask: CouncilAsk = { kind: "page", url: "https://ember.example/", about: { who: "a", task: "b" }, freedom: "keep" }, kept = () => Object.keys(sessionStorage);
beforeEach(() => { sessionStorage.clear(); councilDraft.reset(); });

test("a review that was started without the business brief comes back without it", () => { const brief = (background?: string) => councilDraftOf(background === undefined ? ask : { ...ask, background }, ["ui", "web", "art"], null).brief; expect([brief(), brief("We sell candles"), brief("")]).toEqual([true, true, false]); });
test("an upload that ends after somebody signed out stores nothing of theirs", async () => {
  councilDraft.of("ann", "t1"); councilDraft.change((d) => ({ ...d, url: "ember.example" })); expect(kept()).toHaveLength(1); await forgetWorks("ann"); expect(kept()).toHaveLength(0);
  councilPictures((p) => p); expect(kept()).toHaveLength(0); councilDraft.of("bob", "t1"); councilDraft.change((d) => ({ ...d, url: "wick.example" })); expect(kept()).toHaveLength(1);
});
test("a picture that isn't one is told what the council takes", async () => { councilDraft.of("cat", "t1"); addToCouncil("t1" as never, [new File(["<svg/>"], "a.png", { type: "image/png" })]); await vi.waitFor(() => expect(councilDraft.now().pictures[0]!.error).toContain("Use a PNG, JPEG or WebP of up to")); });
