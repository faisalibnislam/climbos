import { DEFAULT_STRENGTH, SIGNAL_KINDS, type SignalKind } from "@climbos/leads/intent";
import { Card, PageBody } from "@/components/ui";
import { EvidencePanel, type EvidenceSignal } from "../../app/[slug]/leads/intent/evidence-panel";
import { HotThisWeekCard } from "../../app/[slug]/leads/intent/hot-this-week";
import { IntentBadge } from "../../app/[slug]/leads/intent/intent-badge";
import { IntentFilterFields } from "../../app/[slug]/leads/intent/intent-filters";
import { IntentSettingsForm } from "../../app/[slug]/leads/intent/intent-settings-form";

const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
const reasons = [
  { signal_id: "s1", kind: "funding", text: "Raised $5M", count: 1, at: day(12) },
  { signal_id: "s2", kind: "hiring", text: "Hiring 3 sales roles", count: 1, at: day(3) },
  { signal_id: "s3", kind: "engagement", text: "Opened your pricing page", count: 2, at: day(1) },
];
const signals: EvidenceSignal[] = [
  { id: "s3", kind: "engagement", title: "Opened your pricing page", reason: "Opened your pricing page", detail: {}, strength: 0.7, source: "outreach", source_url: null, event_at: day(1), detected_at: day(1), seen_at: null },
  { id: "s2", kind: "hiring", title: "Hiring for Payroll: 2 roles (Payroll Specialist, Payroll Lead)", reason: "Hiring for Payroll: 2 roles", detail: {}, strength: 0.85, source: "greenhouse", source_url: "https://job-boards.greenhouse.io/example", event_at: day(3), detected_at: day(3), seen_at: null },
  { id: "s1", kind: "funding", title: "Raised $5M (SEC Form D, filed 2026-11-18)", reason: "Raised $5M", detail: {}, strength: 0.95, source: "sec_form_d", source_url: "https://www.sec.gov/Archives/edgar/data/1/000000000026000001/0000000000-26-000001-index.htm", event_at: day(12), detected_at: day(10), seen_at: day(5) },
  { id: "s4", kind: "advertising", title: "Started advertising: Meta Pixel added to their site", reason: "Started advertising (Meta Pixel)", detail: {}, strength: 0.7, source: "webappanalyzer", source_url: "https://example.com/", event_at: day(8), detected_at: day(8), seen_at: day(5) },
  { id: "s5", kind: "website_change", title: "Pricing page changed", reason: "Changed their pricing page", detail: { before: "Basic $15 a month. Pro $35 a month.", after: "Basic $19 a month. Pro $45 a month. Team plan now available." }, strength: 0.5, source: "website", source_url: "https://example.com/pricing", event_at: day(20), detected_at: day(20), seen_at: day(5) },
  { id: "s6", kind: "engagement", title: "Replied: not interested", reason: "Replied: not interested", detail: {}, strength: 0, source: "outreach", source_url: null, event_at: day(40), detected_at: day(40), seen_at: day(30) },
];

export function IntentPreview() {
  const weights = Object.fromEntries(SIGNAL_KINDS.map((k) => [k, Math.round(DEFAULT_STRENGTH[k] * 100)])) as Record<SignalKind, number>;
  const origin = Object.fromEntries(SIGNAL_KINDS.map((k) => [k, k === "funding" ? "learned" : k === "news" ? "yours" : "default"])) as Record<SignalKind, "default" | "learned" | "yours">;
  const watch = Object.fromEntries(SIGNAL_KINDS.map((k) => [k, k !== "news"])) as Record<SignalKind, boolean>;
  return (
    <PageBody width="full" className="flex flex-col gap-6 p-6">
      <Card className="flex flex-wrap items-center gap-4 p-4">
        <IntentBadge score={86} reasons={reasons} />
        <IntentBadge score={44} reasons={reasons.slice(1)} />
        <IntentBadge score={12} reasons={reasons.slice(2)} />
        <IntentBadge score={null} />
        <form className="flex flex-wrap gap-2"><IntentFilterFields intent="hot" signal="funding" /></form>
      </Card>
      <div className="grid gap-6 lg:grid-cols-[1fr_380px]">
        <EvidencePanel
          slug="preview"
          companyId="00000000-0000-0000-0000-000000000000"
          score={86}
          reasons={reasons}
          need={{ offering: "Payroll software", because: "They raised $5M and are hiring two payroll roles, so payroll work is growing.", signal_ids: ["s1", "s2"], at: day(1) }}
          signals={signals}
          hiring={{ provider: "greenhouse", board_url: "https://job-boards.greenhouse.io/example", open_roles: 14, more: false, departments: [{ name: "Sales", count: 6 }, { name: "Finance", count: 3 }], titles: [], locations: [], checked_at: day(3) }}
          canEdit
        />
        <HotThisWeekCard
          slug="preview"
          rows={[
            { company_id: "a", name: "Acme Robotics", score: 86, previous: 31, reasons, need: { offering: "Payroll software", because: "x", signal_ids: [] } },
            { company_id: "b", name: "Bright Smile Dental", score: 72, previous: null, reasons: [{ signal_id: "x", kind: "expansion", text: "New location in Round Rock", count: 1, at: day(6) }], need: null },
          ]}
        />
      </div>
      <IntentSettingsForm slug="preview" canEdit values={{ weights, origin, watch, keywords: "payroll, bookkeeping", aiMatch: true }} />
    </PageBody>
  );
}
