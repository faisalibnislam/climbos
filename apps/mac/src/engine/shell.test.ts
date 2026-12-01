import { describe, expect, it } from "vitest";
import { makeShellRenderer } from "./page-reader";
import { createShellClient } from "./shell";

/** A shell client whose requests land in `sent`; `answer` plays the Tauri shell's reply. */
function fakeShell(available = true) {
  const sent: { requestId: string; command: string; params: Record<string, unknown> }[] = [];
  const shell = createShellClient((line) => sent.push(JSON.parse(line)), available);
  const answer = (i: number, reply: { result?: unknown; error?: string }) => shell.handlers["shell.result"]!({ requestId: sent[i]!.requestId, ...reply });
  const event = (e: Record<string, unknown>) => shell.handlers["shell.event"]!(e);
  return { shell, sent, answer, event };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("requests to the Tauri shell", () => {
  it("sends a shell event line and settles on the shell's answer", async () => {
    const { shell, sent, answer } = fakeShell();
    const ok = shell.request("render_page", { url: "https://acme.test/" });
    const bad = shell.request("mdns.browse", { type: "climbos" });
    expect(sent.map((s) => [s.command, s.params])).toEqual([
      ["render_page", { url: "https://acme.test/" }],
      ["mdns.browse", { type: "climbos" }],
    ]);
    expect(sent[0]).toMatchObject({ event: "shell" });
    answer(1, { error: "No network" });
    answer(0, { result: { html: "<p>hi</p>" } });
    await expect(ok).resolves.toEqual({ html: "<p>hi</p>" });
    await expect(bad).rejects.toThrow("No network");
  });

  it("times out, fails waiting requests on close, and refuses without the shell", async () => {
    const { shell } = fakeShell();
    await expect(shell.request("render_page", {}, 10)).rejects.toThrow(/didn't answer/);
    const waiting = shell.request("render_page", {});
    shell.close();
    await expect(waiting).rejects.toThrow(/stopping/);
    await expect(shell.request("mdns.stop_browse", {})).rejects.toThrow(/stopping/); // nothing more is written after close
    await expect(fakeShell(false).shell.request("render_page", {})).rejects.toThrow(/app window/);
  });
});

describe("the page reader (hidden app window)", () => {
  const allowAll = async () => undefined;

  it("returns the rendered page and its final address", async () => {
    const { shell, sent, answer } = fakeShell();
    const render = makeShellRenderer(shell, { checkUrl: allowAll });
    const page = render("https://acme.test/");
    await tick();
    expect(sent[0]).toMatchObject({ command: "render_page", params: { url: "https://acme.test/", timeoutMs: 15_000 } });
    answer(0, { result: { html: "<html><body><h1>Rendered</h1></body></html>", url: "https://www.acme.test/" } });
    await expect(page).resolves.toEqual({ html: "<html><body><h1>Rendered</h1></body></html>", url: "https://www.acme.test/" });
  });

  it("refuses private addresses before and after (a redirect to one is dropped)", async () => {
    const { shell, sent, answer } = fakeShell();
    const checkUrl = async (u: string) => {
      if (/169\.254|localhost/.test(u)) throw new Error("private");
    };
    const render = makeShellRenderer(shell, { checkUrl });
    await expect(render("http://169.254.169.254/latest/meta-data")).resolves.toBeNull();
    expect(sent).toHaveLength(0);
    const page = render("https://acme.test/");
    await tick();
    answer(0, { result: { html: "<p>internal</p>", url: "http://localhost:8080/" } });
    await expect(page).resolves.toBeNull();
  });

  it("returns null when the shell fails or isn't there, and caps pages in flight", async () => {
    const errors: string[] = [];
    const { shell, sent, answer } = fakeShell();
    const render = makeShellRenderer(shell, { checkUrl: allowAll, maxConcurrent: 2, onError: (m) => errors.push(m) });
    const pages = [render("https://a.test/"), render("https://b.test/"), render("https://c.test/")];
    await tick();
    expect(sent).toHaveLength(2); // the third waits for a free slot
    answer(0, { error: "The page didn't load in time." });
    await tick();
    await tick();
    expect(sent).toHaveLength(3);
    answer(1, { result: { html: "", url: "https://b.test/" } });
    answer(2, { result: { html: "<p>c</p>", url: "https://c.test/" } });
    expect(await Promise.all(pages)).toEqual([null, null, { html: "<p>c</p>", url: "https://c.test/" }]);
    expect(errors).toEqual(["The page didn't load in time."]);
    await expect(makeShellRenderer(fakeShell(false).shell, { checkUrl: allowAll })("https://a.test/")).resolves.toBeNull();
  });
});

