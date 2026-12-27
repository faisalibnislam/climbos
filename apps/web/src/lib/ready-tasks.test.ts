// Tasks to pick with one press on New test: what each tells visitors, what shows that somebody did it, and what never happens.
import { describe, expect, test } from "vitest";
import { onPage } from "@climbos/engine";
import { blank } from "@/screens/app";
import { pickedTask, readyTask, READY_TASKS } from "./ready-tasks";

const named = (title: string) => READY_TASKS.find((t) => t.title === title)!, site = { ...blank(), address: "a.com", mode: "task" as const };
describe("ready tasks", () => {
  test("are the four people ask for most, in plain words", () => {
    expect(READY_TASKS.map((t) => t.title)).toEqual(["Find the price", "Cancel or downgrade", "Recover from a mistake", "Contact support"]);
    for (const t of READY_TASKS) { expect(t.task).toMatch(/^[A-Z][^\n]{20,200}\.$/); expect(t.task).not.toMatch(/\b(they|visitors?|users?|website’s|UX|flow|navigate)\b/i); }
  });
  test("each fills the task, says what shows success and what visitors never do", () => {
    for (const t of READY_TASKS) for (const signedIn of [false, true]) {
      const part = readyTask({ ...site, signedIn }, t), after = { ...site, signedIn, ...part };
      expect(part.task).toBe(t.task); expect(pickedTask(after)).toBe(t);
      expect(t.shows(after).length).toBeGreaterThan(30); expect(t.never).toMatch(/climbOS stops|never/);
    }
  });
  test("set what climbOS can see for itself, and nothing where a guess would count people as failing", () => {
    expect(readyTask(site, named("Contact support"))).toMatchObject({ goalPage: "/thank-you*", goalText: "" });
    expect(readyTask({ ...site, signedIn: true }, named("Cancel or downgrade"))).toMatchObject({ goalPage: "/cancellation-confirmed*", goalText: "" });
    // Someone who isn't signed in can't get to the button that ends it.
    expect(readyTask(site, named("Cancel or downgrade"))).toMatchObject({ goalPage: "", goalText: "" });
    for (const title of ["Find the price", "Recover from a mistake"]) expect(readyTask(site, named(title))).toMatchObject({ goalPage: "", goalText: "" });
  });
  test("a page that comes after the last button counts once that button is pressed, since the study stops it", () => { for (const t of READY_TASKS) { const { goalPage } = readyTask({ ...site, signedIn: true }, t); expect(!goalPage || /thank|confirm/i.test(goalPage)).toBe(true); } });
  test("say so when the words that show success were cleared or changed", () => {
    const t = named("Contact support"), d = { ...site, ...readyTask(site, t) };
    expect(t.shows(d)).toContain("last button"); expect(t.shows({ ...d, goalPage: "" })).toContain("what visitors say"); expect(t.shows({ ...d, goalPage: "/help*" })).toContain("you named");
  });
  test("a task somebody wrote is nobody's ready one", () => expect(pickedTask({ ...site, task: "Buy a mug" })).toBeUndefined());
  test("the example for prices is a page as climbOS reads it", () => expect(onPage("https://a.com/pricing/", /\/pricing/.exec(named("Find the price").shows(site))![0])).toBe(true));
});
