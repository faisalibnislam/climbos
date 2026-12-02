// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { IconEllipsis } from "@/components/icons";
import { DropdownMenu, MenuItem, triggerTooltip } from "./menu";

afterEach(cleanup);

describe("menu trigger tooltips", () => {
  it("gives an icon-only trigger its aria-label as a tooltip, and a trigger with words none", () => {
    expect(triggerTooltip(<button aria-label="Actions for Acme"><IconEllipsis /></button>)).toBe("Actions for Acme");
    expect(triggerTooltip(<button aria-label="Sort">Sort <IconEllipsis /></button>)).toBeNull();
    expect(triggerTooltip(<button aria-label="Sort"><span>Newest</span></button>)).toBeNull();
    expect(triggerTooltip(<button><IconEllipsis /></button>)).toBeNull();
  });

  it("wraps the ⋯ trigger in the climbOS Tooltip, which shows on keyboard focus", () => {
    render(
      <DropdownMenu trigger={<button type="button" aria-label="More company actions"><IconEllipsis /></button>}>
        <MenuItem onClick={() => {}}>Open</MenuItem>
      </DropdownMenu>,
    );
    const button = screen.getByRole("button", { name: "More company actions" });
    expect(button.closest("[data-tooltip]")).not.toBeNull();
    button.focus();
    fireEvent.focus(button);
    // jsdom has no :focus-visible; the tooltip's markup is what matters here.
    expect(button.getAttribute("title")).toBeNull();
  });

  it("lets a caller turn it off", () => {
    render(
      <DropdownMenu tooltip={false} trigger={<button type="button" aria-label="More"><IconEllipsis /></button>}>
        <MenuItem onClick={() => {}}>Open</MenuItem>
      </DropdownMenu>,
    );
    expect(screen.getByRole("button", { name: "More" }).closest("[data-tooltip]")).toBeNull();
  });
});
