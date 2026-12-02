// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { installLaunchFeel } from "./launch-feel";

let undo = () => {};
afterEach(() => {
  undo();
  document.body.innerHTML = "";
  document.documentElement.removeAttribute("data-climbos-dev");
});

const right = (el: Element) => {
  const e = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
  el.dispatchEvent(e);
  return e.defaultPrevented;
};
const key = (init: KeyboardEventInit) => {
  const e = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  document.body.dispatchEvent(e);
  return e.defaultPrevented;
};

describe("launch screen feel", () => {
  it("blocks the web view menu except in text fields, and the reload and zoom keys", () => {
    document.body.innerHTML = `<p id="p">Sign in</p><input id="i" />`;
    undo = installLaunchFeel();
    expect(right(document.getElementById("p")!)).toBe(true);
    expect(right(document.getElementById("i")!)).toBe(false);
    expect(key({ key: "r", metaKey: true })).toBe(true);
    expect(key({ key: "=", metaKey: true })).toBe(true);
    expect(key({ key: "a", metaKey: true })).toBe(false);
  });

  it("leaves climbOS Dev its menu and ⌘R", () => {
    document.documentElement.setAttribute("data-climbos-dev", "");
    document.body.innerHTML = `<p id="p">Sign in</p>`;
    undo = installLaunchFeel();
    expect(right(document.getElementById("p")!)).toBe(false);
    expect(key({ key: "r", metaKey: true })).toBe(false);
  });
});
