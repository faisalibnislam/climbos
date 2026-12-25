// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { click, clear, draw, find, said } from "@/screens/dom.fixture";
import { PictureField } from "./picture-crop";

type Cut = [x: number, y: number, side: number];
let cuts: Cut[] = [];
beforeEach(() => {
  cuts = [];
  // The pretend browser draws nothing, so what is asked of it is written down instead.
  vi.stubGlobal("createImageBitmap", async (f: File) => { if (f.name === "broken.png") throw new Error("no"); return { width: 400, height: 200, close() {} }; });
  HTMLCanvasElement.prototype.getContext = (() => ({ clearRect() {}, drawImage: (...a: unknown[]) => { if (a.length === 9) cuts.push([a[1], a[2], a[3]] as Cut); }, translate() {}, rotate() {} })) as never;
  HTMLCanvasElement.prototype.toBlob = function (done: BlobCallback) { done(new Blob(["cut"], { type: "image/webp" })); };
});
afterEach(async () => { await clear(); vi.unstubAllGlobals(); });
const face = (p: string | null) => <i>{p}</i>;
const choose = async (name = "me.png", type = "image/png", size?: number) => {
  const e = document.querySelector<HTMLInputElement>("input[type=file]")!, f = new File(["x"], name, { type });
  if (size) Object.defineProperty(f, "size", { value: size });
  Object.defineProperty(e, "files", { value: [f], configurable: true });
  await act(async () => { e.dispatchEvent(new Event("change", { bubbles: true })); await new Promise((go) => setTimeout(go, 20)); });
};
const last = () => cuts.at(-1)!;

test("choosing a picture opens the crop, and nothing is saved until Save", async () => {
  const save = vi.fn(async () => {});
  await draw(<PictureField picture={null} round face={face} save={save} />);
  await choose();
  expect(said()).toContain("Crop the picture"); expect(save).not.toHaveBeenCalled(); expect(last()).toEqual([100, 0, 200]);
  await click("button", "Save"); await act(async () => { await new Promise((go) => setTimeout(go, 20)); });
  expect(save).toHaveBeenCalledWith(btoa("cut")); expect(said()).not.toContain("Crop the picture");
});
test("the arrow keys and plus move and zoom it, a turn turns it, and Reset puts it back", async () => {
  await draw(<PictureField picture={null} face={face} save={async () => {}} />); await choose();
  const stage = document.querySelector<HTMLElement>("[data-crop]")!, key = (k: string) => act(async () => { stage.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true })); });
  expect((find("button", "Reset") as HTMLButtonElement).disabled).toBe(true);
  await key("+"); expect(last()[2]).toBeLessThan(200);
  await key("ArrowRight"); const x = last()[0]; await key("ArrowRight"); expect(last()[0]).toBeGreaterThan(x);
  await click("button", "Turn"); await click("button", "Reset");
  expect(last()).toEqual([100, 0, 200]);
});
test("a save that fails says so and keeps the crop open", async () => {
  await draw(<PictureField picture={null} face={face} save={async () => { throw new Error("x"); }} />); await choose(); await click("button", "Save");
  await act(async () => { await new Promise((go) => setTimeout(go, 20)); });
  expect(said()).toContain("Crop the picture"); expect(said()).toContain("Something went wrong");
});
test("a file that isn't a picture, is far too large or can't be opened is refused in words", async () => {
  await draw(<PictureField picture={null} face={face} save={async () => {}} />);
  await choose("a.gif", "image/gif"); expect(said()).toContain("Use a PNG, JPEG or WebP picture.");
  await choose("big.png", "image/png", 21_000_000); expect(said()).toContain("Use a picture under 20 MB.");
  await choose("broken.png"); expect(said()).toContain("That picture can’t be opened."); expect(said()).not.toContain("Crop the picture");
});
test("cancelling keeps the old picture", async () => {
  const save = vi.fn(async () => {});
  await draw(<PictureField picture="https://x.test/a.webp" face={face} save={save} />); await choose(); await click("button", "Cancel");
  expect(save).not.toHaveBeenCalled(); await click("button", "Remove"); expect(save).toHaveBeenCalledWith(null);
});
