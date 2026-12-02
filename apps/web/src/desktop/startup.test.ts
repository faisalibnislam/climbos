// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { bindStartupView, engineStepWords, pageSettled, startupLine } from "./startup";

// index.html's startup view, as shipped.
const VIEW = `<div id="startup"><div><p>Opening climbOS</p><div role="progressbar" aria-valuenow="15"><div data-startup-bar style="width: 15%"></div></div>
<p data-startup-step>Loading climbOS</p><p data-startup-slow class="startup-slow">Loading the app is slow.</p></div></div><div id="root"></div>`;

function fakeClock() {
  let now = 0;
  let timers: { at: number; fn: () => void; id: number }[] = [];
  let next = 1;
  return {
    now: () => now,
    setTimeout: (fn: () => void, ms: number) => (timers.push({ at: now + ms, fn, id: next }), next++),
    clearTimeout: (h: unknown) => (timers = timers.filter((t) => t.id !== h)),
    advance(ms: number) {
      now += ms;
      const due = timers.filter((t) => t.at <= now);
      timers = timers.filter((t) => t.at > now);
      for (const t of due) t.fn();
    },
  };
}

afterEach(() => {
  document.body.innerHTML = "";
});

const el = (sel: string) => document.querySelector<HTMLElement>(sel)!;

describe("desktop startup view", () => {
  it("shows each step with a bar, and a slow note only when a step runs long", () => {
    document.body.innerHTML = VIEW;
    const clock = fakeClock();
    clock.advance(400); // the code loaded in 400 ms
    const view = bindStartupView(el("#startup"), clock);
    view.step("data");
    expect(el("[data-startup-step]").textContent).toBe("Opening your data");
    expect(el("[data-startup-bar]").style.width).toBe("45%");
    expect(el("[role=progressbar]").getAttribute("aria-valuenow")).toBe("45");
    expect(el("[data-startup-slow]").hidden).toBe(true);
    clock.advance(3_100);
    expect(el("[data-startup-slow]").hidden).toBe(false);
    expect(el("[data-startup-slow]").textContent).toMatch(/Opening your data is slow/);
    view.step("page");
    expect(el("[data-startup-step]").textContent).toBe("Opening this page");
    expect(el("[data-startup-slow]").hidden).toBe(true);
    clock.advance(200);
    expect(view.finish()).toEqual({ code: 400, data: 3_100, page: 200 });
    expect(el("#startup").hasAttribute("data-done")).toBe(true);
    clock.advance(250);
    expect(document.getElementById("startup")).toBeNull();
  });

  it("shows what the engine is still starting, in words, and is slow sooner when it already ran a while", () => {
    document.body.innerHTML = VIEW;
    const clock = fakeClock();
    const view = bindStartupView(el("#startup"), clock);
    view.step("data", { name: "starting_jobs", ms: 2_500 });
    expect(el("[data-startup-step]").textContent).toBe("Starting background work");
    clock.advance(600);
    expect(el("[data-startup-slow]").hidden).toBe(false);
    expect(el("[data-startup-slow]").textContent).toMatch(/Background work is slow to start/);
    view.step("data");
    expect(el("[data-startup-step]").textContent).toBe("Opening your data");
    expect(Object.keys(view.timings())).toEqual(["code", "engine:starting_jobs"]);
  });

  it("names the engine's steps", () => {
    expect(engineStepWords("opening_database").label).toBe("Opening your data");
    expect(engineStepWords("opening_directory").label).toBe("Opening your data");
    expect(engineStepWords("installing_cloud_sync").label).toBe("Starting sync");
    expect(engineStepWords("checking_sign_in").label).toBe("Checking your sign-in");
    expect(engineStepWords("starting_jobs").label).toBe("Starting background work");
    expect(engineStepWords("something_new").label).toBe("Starting climbOS");
  });

  it("works without the view (nothing to update) and finishes once", () => {
    const view = bindStartupView(null, fakeClock());
    view.step("data");
    expect(view.finish()).not.toBeNull();
    expect(view.finish()).toBeNull();
  });

  it("logs one line and waits for the page's skeletons to go", () => {
    expect(startupLine({ code: 400, data: 300, page: 100 })).toBe("startup 800 ms: code 400 ms, data 300 ms, page 100 ms");
    document.body.innerHTML = VIEW;
    expect(pageSettled(document)).toBe(false);
    el("#root").innerHTML = `<div aria-busy="true" aria-label="Loading"></div>`;
    expect(pageSettled(document)).toBe(false);
    el("#root").innerHTML = `<main><h1>Overview</h1></main>`;
    expect(pageSettled(document)).toBe(true);
  });
});
