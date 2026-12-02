// @vitest-environment jsdom
// After an action in the Mac window (docs/action-results.md):
// - every refresh tells views that keep their own state (lib/data-changed.ts);
// - the action ends only when the refreshed data is on screen, so an optimistic value (a deal's new stage, a list
//   chip taken out) doesn't snap back to the old one in between, as it did before.
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Suspense, startTransition, useOptimistic } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { DATA_CHANGED_EVENT } from "@/lib/data-changed";
import { asyncServer } from "../runtime/async-server";
import { desktopAction } from "./actions";
import { refreshData, refreshSettled, resetDesktopCache } from "./cache";

afterEach(() => {
  cleanup();
  resetDesktopCache();
});

describe("refresh after an action", () => {
  it("announces a data change on every refresh", async () => {
    const seen: string[] = [];
    const on = (e: Event) => seen.push((e as CustomEvent<{ source: string }>).detail.source);
    window.addEventListener(DATA_CHANGED_EVENT, on);
    await refreshData();
    window.removeEventListener(DATA_CHANGED_EVENT, on);
    expect(seen).toEqual(["refresh"]);
  });

  it("an action ends with the new data on screen: an optimistic stage never snaps back", async () => {
    const db = { stage: "Lead" };
    const shown: string[] = [];
    const move = desktopAction(async (stage: string) => {
      await new Promise((r) => setTimeout(r, 5));
      db.stage = stage;
      refreshData(); // what revalidatePath() does in the window
      return { ok: true };
    });
    function Picker({ stage }: { stage: string }) {
      const [optimistic, setOptimistic] = useOptimistic(stage);
      shown.push(optimistic);
      return (
        <button
          type="button"
          onClick={() =>
            startTransition(async () => {
              setOptimistic("Won");
              await move("Won");
            })
          }
        >
          {optimistic}
        </button>
      );
    }
    async function Deal() {
      // The loader is slower than the action: the gap where the old stage used to come back.
      await new Promise((r) => setTimeout(r, 30));
      return <Picker stage={db.stage} />;
    }
    const D = asyncServer(Deal);
    render(
      <Suspense fallback={<p>loading</p>}>
        <D />
      </Suspense>,
    );
    expect(await screen.findByRole("button", { name: "Lead" })).toBeTruthy();
    shown.length = 0;
    await userEvent.click(screen.getByRole("button", { name: "Lead" }));
    expect(await screen.findByRole("button", { name: "Won" })).toBeTruthy();
    await act(async () => {
      await refreshSettled();
      await new Promise((r) => setTimeout(r, 60));
    });
    expect(screen.getByRole("button").textContent).toBe("Won");
    // Once "Won" showed, "Lead" never came back.
    expect(shown.slice(shown.indexOf("Won"))).not.toContain("Lead");
  });
});
