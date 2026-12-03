// @vitest-environment jsdom
// December audit #35: the subject and message fields show chips, not {{merge|fallback}} or {a|b},
// stay editable, and hand back exactly the stored syntax.
import { createRef, useState, type Ref } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { TokenField, renderInto, serialize, type TokenFieldHandle } from "./token-field";

afterEach(cleanup);

function Harness({ initial, multiline = true, handle, onValue }: { initial: string; multiline?: boolean; handle?: Ref<TokenFieldHandle>; onValue?: (v: string) => void }) {
  const [v, setV] = useState(initial);
  return (
    <>
      <span id="lbl">Message</span>
      <TokenField
        ref={handle}
        labelledBy="lbl"
        multiline={multiline}
        value={v}
        onChange={(x) => {
          setV(x);
          onValue?.(x);
        }}
      />
      <output data-testid="value">{v}</output>
    </>
  );
}

const box = () => screen.getByRole("textbox", { name: "Message" });

describe("TokenField", () => {
  it("shows chips with plain words and no raw syntax", () => {
    render(<Harness initial={"Hi {{first_name|there}},\n{Hope you're well|Hope all is good}."} />);
    const el = box();
    expect(el.textContent).toBe("Hi First name, or “there”,\nOne of: Hope you're well / Hope all is good.");
    expect(el.textContent).not.toMatch(/[{}]/);
    const chips = el.querySelectorAll("[data-raw]");
    expect(chips).toHaveLength(2);
    expect(chips[0]!.getAttribute("contenteditable")).toBe("false");
  });

  it("reads back exactly the stored text, last empty line included", () => {
    const el = document.createElement("div");
    for (const t of ["Hi {{first_name|there}},\n\n", "{a|b} {{company}} x", ""]) {
      renderInto(el, t, true);
      expect(serialize(el)).toBe(t);
    }
    // Line breaks the browser makes itself (a <br>, or a new <div> line) count as new lines.
    el.innerHTML = 'Hi<br>there<div>again <span data-raw="{{city}}">City</span></div>';
    expect(serialize(el)).toBe("Hi\nthere\nagain {{city}}");
  });

  it("Personalise puts the field at the caret as a chip", () => {
    const handle = createRef<TokenFieldHandle>();
    const seen: string[] = [];
    render(<Harness initial="Hi ," handle={handle} onValue={(v) => seen.push(v)} />);
    const el = box();
    const r = document.createRange();
    r.setStart(el.firstChild!, 3);
    r.collapse(true);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(r);
    act(() => handle.current!.insert("{{first_name|there}}"));
    expect(seen.at(-1)).toBe("Hi {{first_name|there}},");
    expect(el.querySelector("[data-raw]")?.textContent).toBe("First name, or “there”");
  });

  it("turns syntax typed by hand into a chip, and keeps typing as text", () => {
    render(<Harness initial="Hello" />);
    const el = box();
    el.firstChild!.textContent = "Hello {a|b}";
    fireEvent.input(el);
    expect(screen.getByTestId("value").textContent).toBe("Hello {a|b}");
    expect(el.querySelector("[data-raw]")?.textContent).toBe("One of: a / b");
  });

  it("a click on a chip changes its fallback; the stored text follows", async () => {
    render(<Harness initial="Hi {{first_name|there}}" />);
    fireEvent.click(box().querySelector("[data-raw]")!);
    const fallback = await screen.findByPlaceholderText("Leave empty to skip them");
    expect((fallback as HTMLInputElement).value).toBe("there");
    fireEvent.change(fallback, { target: { value: "friend" } });
    expect(screen.getByTestId("value").textContent).toBe("Hi {{first_name|friend}}");
    expect(box().querySelector("[data-raw]")?.textContent).toBe("First name, or “friend”");
    fireEvent.click(screen.getByRole("button", { name: "Take it out" }));
    expect(screen.getByTestId("value").textContent).toBe("Hi ");
  });

  it("the subject stays on one line", () => {
    render(<Harness initial="Quick question" multiline={false} />);
    const el = box();
    expect(el.getAttribute("aria-multiline")).toBeNull();
    fireEvent.keyDown(el, { key: "Enter" });
    expect(screen.getByTestId("value").textContent).toBe("Quick question");
  });
});
