import { describe, expect, it } from "vitest";
import { PLAYBOOKS } from "./playbooks";
import { FUNNEL_STAGES, MODULE_PATHS } from "./types";
import type { BusinessModel } from "../types";

const KEBAB = /^[a-z0-9]+(-[a-z0-9]+)*$/;
// Words that mean a step reaches customers or spends money; any match needs approval.
const NEEDS_APPROVAL = /\b(send|email|message|post|publish|ad spend|budget|campaign)/i;
const HYPE = /\b(boost|skyrocket|guarantee|guaranteed|explode|explosive|massive|instantly|secret)\b/i;
const NOT_A_VERB = new Set(["The", "A", "An", "Your", "This", "That", "If", "When", "Each", "Every", "It", "You", "Our"]);
const SIGNALS = new Set(["search_clicks", "search_impressions", "search_position", "sessions", "users", "revenue", "orders"]);
const MODELS: BusinessModel[] = ["ecommerce", "local_services", "agency", "saas", "b2b"];

const each = (fn: (p: (typeof PLAYBOOKS)[number]) => void) => {
  for (const p of PLAYBOOKS) fn(p);
};

describe("PLAYBOOKS", () => {
  it("has a library of about thirty playbooks", () => {
    expect(PLAYBOOKS.length).toBeGreaterThanOrEqual(24);
  });

  it("uses unique kebab-case keys", () => {
    const keys = PLAYBOOKS.map((p) => p.key);
    expect(new Set(keys).size).toBe(keys.length);
    each((p) => expect(p.key, p.key).toMatch(KEBAB));
  });

  it("keeps titles and summaries within length", () => {
    each((p) => {
      expect(p.title.length, p.key).toBeGreaterThanOrEqual(10);
      expect(p.title.length, p.key).toBeLessThanOrEqual(70);
      expect(p.summary.length, p.key).toBeGreaterThanOrEqual(40);
      expect(p.summary.length, p.key).toBeLessThanOrEqual(300);
    });
  });

  it("has three to six steps that start with a capitalised verb", () => {
    each((p) => {
      expect(p.steps.length, p.key).toBeGreaterThanOrEqual(3);
      expect(p.steps.length, p.key).toBeLessThanOrEqual(6);
      for (const step of p.steps) {
        expect(step.length, `${p.key}: ${step}`).toBeGreaterThanOrEqual(15);
        expect(step.length, `${p.key}: ${step}`).toBeLessThanOrEqual(220);
        const first = step.match(/^[A-Z][a-z]+\b/)?.[0];
        expect(first, `${p.key}: ${step}`).toBeDefined();
        expect(NOT_A_VERB.has(first ?? ""), `${p.key}: ${step}`).toBe(false);
      }
    });
  });

  it("has lowercase keywords without punctuation", () => {
    each((p) => {
      expect(p.keywords.length, p.key).toBeGreaterThan(0);
      for (const k of p.keywords) expect(k, p.key).toMatch(/^[a-z]+( [a-z]+)*$/);
    });
  });

  it("contains no digits, em dashes or hype in its text", () => {
    each((p) => {
      for (const text of [p.title, p.summary, ...p.steps]) {
        expect(text, p.key).not.toMatch(/\d/);
        expect(text, p.key).not.toMatch(/[–—]/);
        expect(text, p.key).not.toMatch(HYPE);
      }
    });
  });

  it("covers every funnel stage with at least four playbooks", () => {
    for (const stage of FUNNEL_STAGES) {
      expect(PLAYBOOKS.filter((p) => p.stage === stage).length, stage).toBeGreaterThanOrEqual(4);
    }
  });

  it("covers every specific business model in at least three playbooks", () => {
    for (const model of MODELS) {
      expect(PLAYBOOKS.filter((p) => p.industries.includes(model)).length, model).toBeGreaterThanOrEqual(3);
    }
    each((p) => expect(p.industries.length, p.key).toBeGreaterThan(0));
  });

  it("asks for approval whenever a step reaches customers or spends money", () => {
    each((p) => {
      const reaches = p.steps.some((s) => NEEDS_APPROVAL.test(s)) || p.module === "ads";
      if (reaches) expect(p.needsApproval, p.key).toBe(true);
    });
  });

  it("points at a real climbOS module and known signals", () => {
    each((p) => {
      expect(Object.keys(MODULE_PATHS), p.key).toContain(p.module);
      for (const s of p.signals ?? []) expect(SIGNALS.has(s), `${p.key}: ${s}`).toBe(true);
    });
  });
});
