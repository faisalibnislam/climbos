// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { Combobox, matchesOption } from "./combobox";
import { ConfirmProvider, useConfirm } from "./confirm";
import { DatePicker } from "./date-picker";
import { parseISODate, parseTime, timeSteps, todayIn, toISODate } from "./dates";
import { Disclosure } from "./disclosure";
import { checkFiles } from "./file-drop";
import { Select } from "./select";
import { Checkbox } from "./choices";

beforeAll(() => {
  // jsdom lacks a few browser APIs the popups use for positioning and animation.
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView ??= function () {};
  if (!Element.prototype.getAnimations) Element.prototype.getAnimations = () => [];
});
afterEach(cleanup);

const formData = (form: HTMLFormElement) => Object.fromEntries(new FormData(form));

describe("Select", () => {
  const options = [
    { value: "post", label: "Social post" },
    { value: "email", label: "Email" },
    { value: "blog", label: "Blog article" },
  ];

  it("posts its value under its name, like a native select", async () => {
    const user = userEvent.setup();
    render(
      <form data-testid="f">
        <Select name="kind" aria-label="Kind" options={options} defaultValue="email" />
      </form>,
    );
    const form = screen.getByTestId("f") as HTMLFormElement;
    expect(formData(form).kind).toBe("email");

    await user.click(screen.getByRole("combobox", { name: "Kind" }));
    await user.click(await screen.findByRole("option", { name: "Blog article" }));
    await waitFor(() => expect(formData(form).kind).toBe("blog"));
    expect(screen.getByRole("combobox", { name: "Kind" }).textContent).toContain("Blog article");
  });

  it("posts an empty value and shows the placeholder until something is chosen", () => {
    render(
      <form data-testid="f">
        <Select name="kind" aria-label="Kind" options={options} placeholder="Pick one" />
      </form>,
    );
    expect(formData(screen.getByTestId("f") as HTMLFormElement).kind).toBe("");
    expect(screen.getByRole("combobox", { name: "Kind" }).textContent).toContain("Pick one");
  });

  it("supports type-ahead from the keyboard", async () => {
    const user = userEvent.setup();
    render(
      <form data-testid="f">
        <Select name="kind" aria-label="Kind" options={options} defaultValue="post" />
      </form>,
    );
    screen.getByRole("combobox", { name: "Kind" }).focus();
    await user.keyboard("{ArrowDown}");
    await screen.findByRole("listbox");
    await user.keyboard("b");
    await waitFor(() => expect(screen.getByRole("option", { name: "Blog article" }).hasAttribute("data-highlighted")).toBe(true));
    await user.keyboard("{Enter}");
    await waitFor(() => expect(formData(screen.getByTestId("f") as HTMLFormElement).kind).toBe("blog"));
  });
});

describe("Checkbox", () => {
  it("posts name=value only when ticked", async () => {
    const user = userEvent.setup();
    render(
      <form data-testid="f">
        <Checkbox name="channels" value="email" label="Email" />
      </form>,
    );
    const form = screen.getByTestId("f") as HTMLFormElement;
    expect(new FormData(form).getAll("channels")).toEqual([]);
    await user.click(screen.getByText("Email"));
    expect(new FormData(form).getAll("channels")).toEqual(["email"]);
  });
});

describe("useConfirm", () => {
  function Asker() {
    const confirm = useConfirm();
    const [result, setResult] = useState("none");
    return (
      <>
        <button onClick={async () => setResult(String(await confirm({ title: "Delete this deal?", body: "It's removed for everyone.", confirmLabel: "Delete deal", destructive: true })))}>
          Ask
        </button>
        <output>{result}</output>
      </>
    );
  }

  it("resolves true when confirmed and false when cancelled or dismissed", async () => {
    const user = userEvent.setup();
    render(
      <ConfirmProvider>
        <Asker />
      </ConfirmProvider>,
    );
    const output = () => screen.getByRole("status").textContent;

    await user.click(screen.getByText("Ask"));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("Delete this deal?");
    expect(dialog.textContent).toContain("It's removed for everyone.");
    await user.click(screen.getByRole("button", { name: "Delete deal" }));
    await waitFor(() => expect(output()).toBe("true"));

    await user.click(screen.getByText("Ask"));
    await user.click(await screen.findByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(output()).toBe("false"));

    // Back to true, so the Escape case shows a real change.
    await user.click(screen.getByText("Ask"));
    await user.click(await screen.findByRole("button", { name: "Delete deal" }));
    await waitFor(() => expect(output()).toBe("true"));
    await user.click(screen.getByText("Ask"));
    await screen.findByRole("alertdialog");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(output()).toBe("false"));
  });

  it("throws a clear error without a provider", () => {
    const Broken = () => {
      useConfirm();
      return null;
    };
    expect(() => render(<Broken />)).toThrow(/UIProvider/);
  });
});

describe("DatePicker", () => {
  it("moves by day and week with the arrow keys and posts YYYY-MM-DD", async () => {
    const user = userEvent.setup();
    render(
      <form data-testid="f">
        <DatePicker name="day" aria-label="Day" defaultValue="2026-11-18" />
      </form>,
    );
    const form = screen.getByTestId("f") as HTMLFormElement;
    expect(formData(form).day).toBe("2026-11-18");
    expect(screen.getByRole("button", { name: "Day" }).textContent).toContain("18 Nov 2026");

    await user.click(screen.getByRole("button", { name: "Day" }));
    // The chosen day takes focus when the calendar opens.
    await waitFor(() => expect(document.activeElement?.textContent).toBe("18"), { timeout: 5_000 });
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement?.textContent).toBe("19");
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement?.textContent).toBe("26");
    await user.keyboard("{ArrowLeft}{ArrowLeft}");
    expect(document.activeElement?.textContent).toBe("24");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(formData(form).day).toBe("2026-11-24"));
  });

  it("starts the week on Monday", async () => {
    const user = userEvent.setup();
    render(<DatePicker aria-label="Day" defaultValue="2026-11-18" />);
    await user.click(screen.getByRole("button", { name: "Day" }));
    await screen.findByRole("grid");
    const headers = Array.from(document.querySelectorAll("[role=grid] th")).map((h) => h.textContent);
    expect(headers[0]).toMatch(/^Mo/);
    expect(headers[6]).toMatch(/^Su/);
  });

  it("can't choose a day outside min and max", async () => {
    const user = userEvent.setup();
    render(
      <form data-testid="f">
        <DatePicker name="day" aria-label="Day" defaultValue="2026-11-18" min="2026-11-10" max="2026-11-20" />
      </form>,
    );
    await user.click(screen.getByRole("button", { name: "Day" }));
    const late = (await screen.findAllByRole("button")).find((b) => b.textContent === "25" && b.closest("[role=gridcell]"));
    expect(late?.hasAttribute("disabled")).toBe(true);
  });
});

describe("Combobox", () => {
  const countries = ["United Kingdom", "United States", "Germany", "São Tomé and Príncipe"].map((c) => ({ value: c, label: c }));

  it("matches every typed word, ignoring case and accents", () => {
    expect(matchesOption({ value: "x", label: "São Tomé and Príncipe" }, "sao tome")).toBe(true);
    expect(matchesOption({ value: "Europe/London", label: "London", hint: "GMT+0" }, "europe lon")).toBe(true);
    expect(matchesOption({ value: "x", label: "Germany" }, "united")).toBe(false);
  });

  it("filters the list as you type and posts the chosen value", async () => {
    const user = userEvent.setup();
    render(
      <form data-testid="f">
        <Combobox name="country" aria-label="Country" options={countries} />
      </form>,
    );
    await user.type(screen.getByRole("combobox", { name: "Country" }), "unit");
    await waitFor(() => expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["United Kingdom", "United States"]));
    await user.click(screen.getByRole("option", { name: "United States" }));
    await waitFor(() => expect(formData(screen.getByTestId("f") as HTMLFormElement).country).toBe("United States"));
  });
});

describe("Disclosure", () => {
  it("starts closed, opens on click, and keeps closed content in the page", async () => {
    const user = userEvent.setup();
    render(
      <form data-testid="f">
        <Disclosure summary="Advanced">
          <input name="inside" defaultValue="still posts" />
        </Disclosure>
      </form>,
    );
    const trigger = screen.getByRole("button", { name: "Advanced" });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    // A field in a closed panel still posts, as it did inside <details>.
    expect(formData(screen.getByTestId("f") as HTMLFormElement).inside).toBe("still posts");
    await user.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    await user.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  });

  it("honours defaultOpen", () => {
    render(<Disclosure summary="Open" defaultOpen>Body</Disclosure>);
    expect(screen.getByRole("button", { name: "Open" }).getAttribute("aria-expanded")).toBe("true");
  });
});

describe("date helpers", () => {
  it("reads typed times", () => {
    expect(parseTime("9")).toBe("09:00");
    expect(parseTime("930")).toBe("09:30");
    expect(parseTime("2:30 pm")).toBe("14:30");
    expect(parseTime("12am")).toBe("00:00");
    expect(parseTime("14.45")).toBe("14:45");
    expect(parseTime("25:00")).toBeNull();
    expect(parseTime("13pm")).toBeNull();
  });
  it("lists times in steps", () => {
    expect(timeSteps(15)).toHaveLength(96);
    expect(timeSteps(30).slice(0, 3)).toEqual(["00:00", "00:30", "01:00"]);
  });
  it("round-trips ISO dates and rejects impossible ones", () => {
    expect(toISODate(parseISODate("2026-02-28")!)).toBe("2026-02-28");
    expect(parseISODate("2026-02-30")).toBeUndefined();
  });
  it("works out today in a time zone", () => {
    const late = new Date("2026-11-30T23:30:00Z");
    expect(toISODate(todayIn("Asia/Tokyo", late))).toBe("2026-12-01");
    expect(toISODate(todayIn("America/New_York", late))).toBe("2026-11-30");
  });
});

describe("FileDrop checks", () => {
  const file = (name: string, type: string, size: number) => ({ name, type, size }) as File;
  it("explains wrong types and big files in plain words", () => {
    expect(checkFiles([file("a.csv", "text/csv", 10)], { accept: ".csv,text/csv" })).toBeNull();
    expect(checkFiles([file("a.pdf", "application/pdf", 10)], { accept: ".csv", typeHint: "CSV" })).toBe("a.pdf isn't a CSV file.");
    expect(checkFiles([file("big.csv", "text/csv", 3 * 1024 * 1024)], { maxSize: 2 * 1024 * 1024 })).toBe("big.csv is 3.0 MB. The limit is 2.0 MB.");
    expect(checkFiles([file("p.png", "image/png", 1)], { accept: "image/*" })).toBeNull();
  });
});
