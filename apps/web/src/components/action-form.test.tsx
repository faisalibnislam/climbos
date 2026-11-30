// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { formValues, valueOf, withValues } from "@/lib/form-values";
import { ActionForm, FormMessage, useActionForm, useEchoValue } from "./action-form";
import { SubmitButton } from "./submit-button";
import { ConfirmProvider } from "./ui/confirm";

afterEach(cleanup);

type State = { error?: string; ok?: string; values?: Record<string, string | string[]> } | undefined;

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

const wrap = (ui: React.ReactNode) => render(<ConfirmProvider>{ui}</ConfirmProvider>);

describe("form-values echo", () => {
  it("collects text fields, repeats as arrays, and skips files and React's action fields", () => {
    const fd = new FormData();
    fd.append("name", "Ada");
    fd.append("tag", "a");
    fd.append("tag", "b");
    fd.append("$ACTION_ID_abc", "");
    fd.append("logo", new File(["x"], "logo.png"));
    expect(formValues(fd)).toEqual({ name: "Ada", tag: ["a", "b"] });
    expect(valueOf(formValues(fd), "tag")).toBe("a");
  });

  it("adds values to errors only", () => {
    const fd = new FormData();
    fd.append("email", "ada@");
    expect(withValues(fd, { error: "Enter a valid email address." })).toEqual({ error: "Enter a valid email address.", values: { email: "ada@" } });
    expect(withValues(fd, { ok: "Saved." })).toEqual({ ok: "Saved." });
    expect(withValues(fd, undefined)).toBeUndefined();
  });
});

describe("ActionForm", () => {
  it("keeps what was typed when the action returns an error", async () => {
    const user = userEvent.setup();
    const action = vi.fn(async (_: State, fd: FormData): Promise<State> => ({ error: `No ${fd.get("name")} yet.` }));
    wrap(
      <ActionForm action={action}>
        <input aria-label="Name" name="name" />
        <textarea aria-label="Message" name="message" />
        <SubmitButton>Send</SubmitButton>
        <FormMessage />
      </ActionForm>,
    );
    await user.type(screen.getByLabelText("Name"), "Ada");
    await user.type(screen.getByLabelText("Message"), "Hello there");
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "No Ada yet.");
    expect(screen.getByLabelText("Name")).toHaveProperty("value", "Ada");
    expect(screen.getByLabelText("Message")).toHaveProperty("value", "Hello there");
    expect(action).toHaveBeenCalledTimes(1);
  });

  it("clears the form after a success, unless told not to", async () => {
    const user = userEvent.setup();
    const action = async (): Promise<State> => ({ ok: "Added." });
    wrap(
      <>
        <ActionForm action={action}>
          <input aria-label="A" name="a" />
          <SubmitButton>Add A</SubmitButton>
          <FormMessage />
        </ActionForm>
        <ActionForm action={action} resetOnSuccess={false}>
          <input aria-label="B" name="b" />
          <SubmitButton>Add B</SubmitButton>
        </ActionForm>
      </>,
    );
    await user.type(screen.getByLabelText("A"), "one");
    await user.click(screen.getByRole("button", { name: "Add A" }));
    expect(await screen.findByRole("status")).toHaveProperty("textContent", "Added.");
    await waitFor(() => expect(screen.getByLabelText("A")).toHaveProperty("value", ""));

    await user.type(screen.getByLabelText("B"), "two");
    await user.click(screen.getByRole("button", { name: "Add B" }));
    await act(async () => {});
    expect(screen.getByLabelText("B")).toHaveProperty("value", "two");
  });

  it("echoes the submitted values on error, from the browser when the server didn't", async () => {
    const user = userEvent.setup();
    const seen: unknown[] = [];
    function Form() {
      const { form, values } = useActionForm(async (): Promise<State> => ({ error: "Try again." }));
      seen.push(values);
      return (
        <form {...form}>
          <input aria-label="Email" name="email" />
          <button type="submit">Go</button>
        </form>
      );
    }
    wrap(<Form />);
    await user.type(screen.getByLabelText("Email"), "ada@example.com");
    await user.click(screen.getByRole("button", { name: "Go" }));
    await waitFor(() => expect(seen.at(-1)).toEqual({ email: "ada@example.com" }));
  });

  it("re-fills fields from a server echo (the no-JavaScript round trip)", () => {
    function Email() {
      return <input aria-label="Email" name="email" defaultValue={useEchoValue("email") ?? ""} />;
    }
    wrap(
      <ActionForm action={async (s: State) => s} initial={{ error: "Enter a valid email address.", values: { email: "ada@" } }}>
        <Email />
        <FormMessage />
      </ActionForm>,
    );
    expect(screen.getByLabelText("Email")).toHaveProperty("value", "ada@");
    expect(screen.getByRole("alert").textContent).toBe("Enter a valid email address.");
  });

  it("posts the clicked button's name and value", async () => {
    const user = userEvent.setup();
    const action = vi.fn(async (_: State, fd: FormData): Promise<State> => ({ ok: String(fd.get("intent")) }));
    wrap(
      <ActionForm action={action}>
        <button type="submit" name="intent" value="archive">
          Archive
        </button>
        <FormMessage />
      </ActionForm>,
    );
    await user.click(screen.getByRole("button", { name: "Archive" }));
    expect((await screen.findByRole("status")).textContent).toBe("archive");
  });
});

describe("SubmitButton", () => {
  it("is busy and disabled while the action runs, then comes back", async () => {
    const user = userEvent.setup();
    const gate = deferred<State>();
    wrap(
      <ActionForm action={() => gate.promise}>
        <input aria-label="Name" name="name" />
        <SubmitButton pendingLabel="Saving">Save</SubmitButton>
      </ActionForm>,
    );
    await user.click(screen.getByRole("button", { name: "Save" }));
    const busy = await screen.findByRole("button", { name: "Saving" });
    expect(busy.getAttribute("aria-busy")).toBe("true");
    expect(busy).toHaveProperty("disabled", true);
    await act(async () => gate.resolve({ ok: "Saved." }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Save" })).toHaveProperty("disabled", false));
  });

  it("can't send the form twice while it's pending", async () => {
    const user = userEvent.setup();
    const gate = deferred<State>();
    const action = vi.fn(() => gate.promise);
    wrap(
      <ActionForm action={action}>
        <input aria-label="Name" name="name" />
        <SubmitButton>Save</SubmitButton>
      </ActionForm>,
    );
    await user.click(screen.getByRole("button", { name: "Save" }));
    await user.type(screen.getByLabelText("Name"), "x{Enter}");
    expect(action).toHaveBeenCalledTimes(1);
    await act(async () => gate.resolve(undefined));
  });
});
