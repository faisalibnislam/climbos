// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Checkbox, ContextOnlyMenu, CopyMenuItem, DataTable, DropdownMenu, MenuItem, PageHeader } from "@/components/ui";
import { SelectionRunBar, SelectRow } from "@/components/manual-run/selection";
import { appFeelCss, CHROME_SELECTOR, CONTENT_SELECTOR, decideContextMenu, decideKey, DEV_ATTRIBUTE, installAppFeel, isSelectable } from "./app-feel";
import { LinkMenu } from "./link-menu";

vi.mock("@/app/manual-run-actions", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }), useParams: () => ({ slug: "acme" }) }));
vi.mock("@/lib/use-job-request", () => ({ useJobRequest: () => ({ state: "idle" }) }));

let undo = () => {};
beforeEach(() => {
  undo = installAppFeel();
});
afterEach(() => {
  undo();
  cleanup();
  document.documentElement.removeAttribute(DEV_ATTRIBUTE);
  window.getSelection()?.removeAllRanges();
});

/** A right-click; true when the web view's own menu was stopped. */
function rightClick(el: Element, init: MouseEventInit = {}): boolean {
  const e = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 50, ...init });
  act(() => {
    el.dispatchEvent(e);
  });
  return e.defaultPrevented;
}

type Row = { id: string; name: string; ticked?: boolean };
const onOpen = vi.fn();

function Table({ rows, bulk = false }: { rows: Row[]; bulk?: boolean }) {
  return (
    <>
      <DataTable
        caption="Companies"
        columns={[{ key: "name", header: "Name", cell: (r) => <a href={`/app/acme/leads/companies/${r.id}`}>{r.name}</a> }, { key: "site", header: "Site", cell: () => <a href="https://example.com/">example.com</a> }]}
        rows={rows}
        rowKey={(r) => r.id}
        selection={{ cell: (r) => <Checkbox aria-label={`Select ${r.name}`} checked={!!r.ticked} /> }}
        actions={(r) => (
          <DropdownMenu contextMenu="row" trigger={<button type="button" aria-label={`Actions for ${r.name}`}>⋯</button>}>
            <MenuItem onClick={() => onOpen(r.id)}>Open {r.name}</MenuItem>
            <MenuItem onClick={() => {}}>Enrich {r.name}</MenuItem>
          </DropdownMenu>
        )}
      />
      {bulk ? (
        <ContextOnlyMenu kind="bulk" label="Selected">
          <MenuItem onClick={() => {}}>Enrich the selected</MenuItem>
        </ContextOnlyMenu>
      ) : null}
      <p id="plain">Some words on the page</p>
      <input id="field" defaultValue="typed" />
      <LinkMenu />
    </>
  );
}

const desktopRow = (name: string) => screen.getAllByText(name).find((el) => el.closest("tr"))!;

describe("the right-click menu", () => {
  it("gives plain areas nothing in the release app, and the web view's menu in climbOS Dev", () => {
    render(<Table rows={[{ id: "1", name: "Acme" }]} />);
    const plain = document.getElementById("plain")!;
    expect(rightClick(plain)).toBe(true);
    expect(screen.queryByRole("menu")).toBeNull();
    document.documentElement.setAttribute(DEV_ATTRIBUTE, "");
    expect(rightClick(plain)).toBe(false);
  });

  it("leaves text fields and selected text their native menu (Cut / Copy / Paste, Copy and Look Up)", () => {
    render(<Table rows={[{ id: "1", name: "Acme" }]} />);
    expect(rightClick(document.getElementById("field")!)).toBe(false);
    const plain = document.getElementById("plain")!;
    const range = document.createRange();
    range.selectNodeContents(plain);
    window.getSelection()!.addRange(range);
    expect(rightClick(plain)).toBe(false);
  });

  it("opens the row's own ⋯ menu at the pointer, with the same items, and closes on Escape", async () => {
    render(<Table rows={[{ id: "1", name: "Acme" }, { id: "2", name: "Bolt" }]} />);
    // The row's cell, not a link: the row's menu.
    const cell = desktopRow("Acme").closest("tr")!.querySelectorAll("td")[1]!;
    expect(rightClick(cell)).toBe(true);
    const item = await screen.findByRole("menuitem", { name: "Open Acme" });
    expect(screen.queryByRole("menuitem", { name: "Open Bolt" })).toBeNull();
    fireEvent.click(item);
    expect(onOpen).toHaveBeenCalledWith("1");
    await waitFor(() => expect(screen.queryByRole("menuitem", { name: "Open Acme" })).toBeNull());
    rightClick(desktopRow("Bolt").closest("tr")!.querySelectorAll("td")[1]!);
    const menu = await screen.findByRole("menu");
    fireEvent.keyDown(menu, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  });

  it("gives an in-app link inside a row the row's menu, and an external link the link menu", async () => {
    render(<Table rows={[{ id: "1", name: "Acme" }]} />);
    rightClick(desktopRow("Acme"));
    expect(await screen.findByRole("menuitem", { name: "Open Acme" })).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    const site = screen.getAllByText("example.com").find((el) => el.closest("tr"))!;
    expect(rightClick(site)).toBe(true);
    expect(await screen.findByRole("menuitem", { name: "Open in browser" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Copy link" })).toBeTruthy();
  });

  it("opens Open in browser through the engine (the shell's opener), never in the window", async () => {
    vi.stubEnv("NEXT_PUBLIC_CLIMBOS_DESKTOP", "1");
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ ok: "Opened" }), { status: 200 }));
    render(<Table rows={[{ id: "1", name: "Acme" }]} />);
    rightClick(screen.getAllByText("example.com").find((el) => el.closest("tr"))!);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Open in browser" }));
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    const [path, init] = fetch.mock.calls[0]!;
    expect(path).toBe("/__climbos/open-url");
    expect(JSON.parse(String(init?.body))).toEqual({ url: "https://example.com/" });
    fetch.mockRestore();
    vi.unstubAllEnvs();
  });

  it("opens a click on a link to another site in the browser, and leaves in-app links to the window", async () => {
    vi.stubEnv("NEXT_PUBLIC_CLIMBOS_DESKTOP", "1");
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 200 }));
    render(
      <>
        <a href="https://bombardier.com/en">Bombardier</a>
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- a plain in-app link */}
        <a href="/app/acme/overview">Overview</a>
      </>,
    );
    const away = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
    act(() => {
      screen.getByText("Bombardier").dispatchEvent(away);
    });
    expect(away.defaultPrevented).toBe(true);
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/__climbos/open-url", expect.objectContaining({ body: JSON.stringify({ url: "https://bombardier.com/en" }) })));
    const home = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
    screen.getByText("Overview").dispatchEvent(home);
    expect(home.defaultPrevented).toBe(false);
    fetch.mockRestore();
    vi.unstubAllEnvs();
  });

  it("gives a link outside any row Open and Copy link, and an email link Copy email", async () => {
    render(
      <>
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- a plain link, as the right-click sees it */}
        <a href="/app/acme/overview">Overview</a>
        <a href="mailto:jo@acme.test">jo@acme.test</a>
        <LinkMenu />
      </>,
    );
    rightClick(screen.getByText("Overview"));
    expect(await screen.findByRole("menuitem", { name: "Open" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Open in browser" })).toBeNull();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    rightClick(screen.getByText("jo@acme.test"));
    expect(await screen.findByRole("menuitem", { name: "Copy email" })).toBeTruthy();
  });

  it("offers the bulk menu on a row inside a multi-row selection, and the row's own menu on a row outside it", async () => {
    render(<Table bulk rows={[{ id: "1", name: "Acme", ticked: true }, { id: "2", name: "Bolt", ticked: true }, { id: "3", name: "Cove" }]} />);
    rightClick(desktopRow("Acme").closest("tr")!.querySelectorAll("td")[1]!);
    expect(await screen.findByRole("menuitem", { name: "Enrich the selected" })).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    rightClick(desktopRow("Cove").closest("tr")!.querySelectorAll("td")[1]!);
    expect(await screen.findByRole("menuitem", { name: "Open Cove" })).toBeTruthy();
  });

  it("opens a record header's menu", async () => {
    render(
      <PageHeader
        record
        title="Acme Ltd"
        actions={
          <DropdownMenu contextMenu="record" trigger={<button type="button" aria-label="More actions">⋯</button>}>
            <MenuItem onClick={() => {}}>Edit details</MenuItem>
          </DropdownMenu>
        }
      />,
    );
    expect(rightClick(screen.getByText("Acme Ltd"))).toBe(true);
    expect(await screen.findByRole("menuitem", { name: "Edit details" })).toBeTruthy();
  });

  it("opens the focused row's menu with Shift+F10 or the Menu key, and moves through it with the arrow keys", async () => {
    render(<Table rows={[{ id: "1", name: "Acme" }]} />);
    const link = desktopRow("Acme");
    link.focus();
    act(() => {
      fireEvent.keyDown(link, { key: "F10", shiftKey: true });
    });
    const menu = await screen.findByRole("menu");
    expect(screen.getByRole("menuitem", { name: "Open Acme" })).toBeTruthy();
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    await waitFor(() => expect(document.querySelector("[data-highlighted]")).not.toBeNull());
    fireEvent.keyDown(document.activeElement ?? menu, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    act(() => {
      fireEvent.keyDown(link, { key: "ContextMenu" });
    });
    expect(await screen.findByRole("menuitem", { name: "Open Acme" })).toBeTruthy();
  });

  it("opens a row's right-click-only menu (no ⋯) and copies with one click", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    render(
      <DataTable
        caption="People"
        columns={[{ key: "name", header: "Name", cell: (p: { id: string; email: string }) => <span>{p.email}</span> }]}
        rows={[{ id: "1", email: "jo@acme.test" }]}
        rowKey={(p) => p.id}
        rowMenu={(p) => (
          <ContextOnlyMenu kind="row" label="Actions for Jo">
            <CopyMenuItem label="email" value={p.email} />
            <CopyMenuItem label="phone" value={null} />
          </ContextOnlyMenu>
        )}
      />,
    );
    const cell = screen.getAllByText("jo@acme.test").find((el) => el.closest("tr"))!;
    expect(rightClick(cell)).toBe(true);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Copy email" }));
    expect(screen.queryByRole("menuitem", { name: "Copy phone" })).toBeNull();
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("jo@acme.test"));
  });

  it("offers a selection bar's runs and Clear as the bulk menu (Leads › People)", async () => {
    render(
      <>
        <DataTable
          caption="People"
          columns={[{ key: "select", header: "", cell: (p: { id: string }) => <SelectRow scope="test-people" id={p.id} value={p.id} label={p.id} /> }, { key: "name", header: "Name", cell: (p) => <span>Person {p.id}</span> }]}
          rows={[{ id: "a" }, { id: "b" }]}
          rowKey={(p) => p.id}
          rowMenu={(p) => (
            <ContextOnlyMenu kind="row" label={`Actions for ${p.id}`}>
              <MenuItem onClick={() => {}}>Open {p.id}</MenuItem>
            </ContextOnlyMenu>
          )}
        />
        <SelectionRunBar scope="test-people" slug="acme" canPay={false} noun={["person", "people"]} of="contact" total={2} />
      </>,
    );
    for (const name of ["Select a", "Select b"]) fireEvent.click(screen.getAllByRole("checkbox", { name }).find((el) => el.closest("tr"))!);
    rightClick(screen.getAllByText("Person a").find((el) => el.closest("tr"))!);
    expect(await screen.findByRole("menuitem", { name: "Enrich 2 people" })).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: "Clear selection" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Selected" })).toBeNull());
    rightClick(screen.getAllByText("Person a").find((el) => el.closest("tr"))!);
    expect(await screen.findByRole("menuitem", { name: "Open a" })).toBeTruthy();
  });

  it("decides the same without React", () => {
    document.body.innerHTML = `<div id="a">words</div><input id="b" />`;
    expect(decideContextMenu(document.getElementById("a"), { dev: false })).toEqual({ kind: "none" });
    expect(decideContextMenu(document.getElementById("a"), { dev: true })).toEqual({ kind: "native" });
    expect(decideContextMenu(document.getElementById("b"), { dev: false })).toEqual({ kind: "native" });
    // A word WebKit selected for its own menu doesn't count: the selection is read at the press.
    expect(decideContextMenu(document.getElementById("a"), { dev: false, selected: false })).toEqual({ kind: "none" });
    expect(decideContextMenu(document.getElementById("a"), { dev: false, selected: true })).toEqual({ kind: "native" });
    // climbOS Dev: Option-right-click is always the web view's menu.
    expect(decideContextMenu(document.getElementById("b"), { dev: true, altKey: true })).toEqual({ kind: "native" });
    document.body.innerHTML = "";
  });
});

describe("keys", () => {
  const k = (key: string, mods: Partial<Record<"metaKey" | "shiftKey" | "ctrlKey" | "altKey", boolean>> = {}) => ({ key, code: "", metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...mods });

  it("blocks reload and zoom in the release app, and keeps ⌘R in climbOS Dev", () => {
    expect(decideKey(k("r", { metaKey: true }), false)).toBe("block");
    expect(decideKey(k("R", { metaKey: true, shiftKey: true }), false)).toBe("block");
    expect(decideKey(k("F5"), false)).toBe("block");
    for (const key of ["=", "+", "-", "0"]) expect(decideKey(k(key, { metaKey: true }), false)).toBe("block");
    expect(decideKey(k("r", { metaKey: true }), true)).toBe("reload");
    expect(decideKey(k("F5"), true)).toBe("reload");
    expect(decideKey(k("=", { metaKey: true }), true)).toBe("block");
  });

  it("passes everything else, and reads the Menu key and Shift+F10 as the menu", () => {
    for (const e of [k("c", { metaKey: true }), k("k", { metaKey: true }), k("j", { metaKey: true }), k("a"), k("Escape"), k("F10")]) expect(decideKey(e, false)).toBe("pass");
    expect(decideKey(k("ContextMenu"), false)).toBe("menu");
    expect(decideKey(k("F10", { shiftKey: true }), false)).toBe("menu");
  });

  it("stops ⌘R in the window", () => {
    const e = new KeyboardEvent("keydown", { key: "r", metaKey: true, bubbles: true, cancelable: true });
    document.body.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    const copy = new KeyboardEvent("keydown", { key: "c", metaKey: true, bubbles: true, cancelable: true });
    document.body.dispatchEvent(copy);
    expect(copy.defaultPrevented).toBe(false);
  });

  it("stops pinch-zoom (ctrl-wheel and WebKit's gesture events)", () => {
    const wheel = new WheelEvent("wheel", { ctrlKey: true, bubbles: true, cancelable: true });
    document.body.dispatchEvent(wheel);
    expect(wheel.defaultPrevented).toBe(true);
    const scroll = new WheelEvent("wheel", { bubbles: true, cancelable: true });
    document.body.dispatchEvent(scroll);
    expect(scroll.defaultPrevented).toBe(false);
    const gesture = new Event("gesturestart", { bubbles: true, cancelable: true });
    document.body.dispatchEvent(gesture);
    expect(gesture.defaultPrevented).toBe(true);
  });
});

describe("selection and dragging", () => {
  it("keeps chrome unselectable and content selectable", () => {
    document.body.innerHTML = `
      <nav><a id="nav" href="/x">Leads</a></nav>
      <button id="btn"><span id="btnText">Enrich</span></button>
      <div role="tablist"><span id="tab">People</span></div>
      <label id="label">Company name <input id="labelled" /></label>
      <table><thead><tr><th id="th">Email</th></tr></thead><tbody><tr><td id="td"><a id="email" href="mailto:a@b.test">a@b.test</a> <button id="copy">Copy</button></td></tr></tbody></table>
      <p id="note">A note</p>
      <div id="answer" data-selectable><span id="answerText">The answer</span></div>
      <pre id="code">npm i</pre>
      <div id="chip">Chip</div>
      <textarea id="ta"></textarea>
      <div contenteditable="true" id="ce"><b id="ceText">bold</b></div>`;
    const sel = (id: string) => isSelectable(document.getElementById(id)!);
    for (const id of ["nav", "btn", "btnText", "tab", "label", "th", "copy", "chip"]) expect([id, sel(id)]).toEqual([id, false]);
    for (const id of ["td", "email", "note", "answer", "answerText", "code", "labelled", "ta", "ce", "ceText"]) expect([id, sel(id)]).toEqual([id, true]);
    document.body.innerHTML = "";
  });

  it("writes the same rules into the stylesheet it installs", () => {
    const css = appFeelCss();
    expect(css).toContain("html { -webkit-user-select: none; user-select: none; }");
    expect(css).toContain(`:where(${CONTENT_SELECTOR}) { -webkit-user-select: text`);
    expect(css).toContain(`:where(${CHROME_SELECTOR}) *`);
    expect(css).toContain("-webkit-user-drag: none");
    expect(document.querySelector("style[data-app-feel]")?.textContent).toBe(css);
  });

  it("stops images and links dragging out, and leaves draggable things alone", () => {
    document.body.innerHTML = `<img id="logo" src="data:," /><a id="link" href="/x">x</a><div draggable="true" id="row"><img id="handle" src="data:," /></div>`;
    const drag = (id: string) => {
      const e = new Event("dragstart", { bubbles: true, cancelable: true });
      document.getElementById(id)!.dispatchEvent(e);
      return e.defaultPrevented;
    };
    expect(drag("logo")).toBe(true);
    expect(drag("link")).toBe(true);
    expect(drag("row")).toBe(false);
    expect(drag("handle")).toBe(false);
    document.body.innerHTML = "";
  });
});
