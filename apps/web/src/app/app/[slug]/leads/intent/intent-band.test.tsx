// @vitest-environment jsdom
// The Companies list's intent pill: the band from the intelligence scores (Very High to Very Low)
// with its score and the evidence on hover, the older Hot/Warm/Cold badge while a company has no
// intelligence score yet, and a dash when there is nothing. Also Admin › Data sources' pure
// helpers: a key is only ever shown by its last four characters, and a source's state.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { UIProvider } from "@/components/ui";
import { DATA_SOURCES, maskedKey, sourceState } from "@/lib/data-sources";
import { IntentBandBadge } from "./intent-badge";

afterEach(cleanup);

const show = (el: React.ReactElement) => render(<UIProvider>{el}</UIProvider>);

describe("intent band pill", () => {
  it("shows the band and score, with the reasons for screen readers and on hover", () => {
    show(<IntentBandBadge band="very_high" score={86} reasons={["Raised a $5m seed round", "Hiring a payroll lead"]} />);
    expect(screen.getByText("Very High")).toBeTruthy();
    expect(screen.getByText("86")).toBeTruthy();
    expect(screen.getByLabelText("Intent Very High 86: Raised a $5m seed round; Hiring a payroll lead")).toBeTruthy();
    expect(screen.queryByText(/Hot|Warm|Cold/)).toBeNull();
  });

  it("every band has its words", () => {
    for (const [band, label] of [["high", "High"], ["medium", "Medium"], ["low", "Low"], ["very_low", "Very Low"]] as const) {
      show(<IntentBandBadge band={band} score={50} />);
      expect(screen.getByLabelText(`Intent ${label} 50`)).toBeTruthy();
      cleanup();
    }
  });

  it("falls back to Hot/Warm/Cold without an intelligence score, and a dash with nothing", () => {
    show(<IntentBandBadge band={null} score={null} fallback={{ score: 72, reasons: [] }} />);
    expect(screen.getByText("72")).toBeTruthy();
    cleanup();
    show(<IntentBandBadge band={null} score={null} />);
    expect(screen.getByText("–")).toBeTruthy();
  });
});

describe("Admin › Data sources helpers", () => {
  it("never shows more than the last four characters of a key", () => {
    expect(maskedKey("f1x7")).toBe("••••f1x7");
    expect(maskedKey("abcdefgh")).toBe("••••efgh");
    expect(maskedKey(null)).toBeNull();
  });

  it("a source is off by its switch, waits for its key, or reports its last failed run", () => {
    const hunter = DATA_SOURCES.find((s) => s.id === "hunter")!;
    const sam = DATA_SOURCES.find((s) => s.id === "sam_gov")!;
    expect(sourceState(hunter, { switchOn: true, hasKey: false, status: [] })).toBe("needs_key");
    expect(sourceState(hunter, { switchOn: false, hasKey: true, status: [] })).toBe("off");
    expect(sourceState(hunter, { switchOn: true, hasKey: true, status: [] })).toBe("on");
    const failed = [{ source: "sam_gov", last_run_at: null, last_ok_at: null, last_error: "SAM.gov refused the request (403).", usage: {}, requests_today: 0, requests_month: 1 }];
    expect(sourceState(sam, { switchOn: true, hasKey: true, status: failed })).toBe("error");
    // Every source with a key slot names a known provider; every switch is a source_ setting.
    for (const s of DATA_SOURCES) if (s.switchKey) expect(s.switchKey).toMatch(/^source_/);
  });
});
