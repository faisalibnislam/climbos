import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { checkWebhookUrl, isPrivateAddress, signWebhook } from "../../../../packages/webhooks/src/index";
import { notificationEmail } from "../../../worker/src/tasks/notification-emails";
import { buildAlerts, cleanAlertRules, digestEmail, intentStreakStart, type AlertCandidates, type DigestItem } from "../../../../packages/leads/src/intel/alerts";
import { cleanBands } from "../../../../packages/leads/src/intel/bands";
import { cleanMonitor } from "../../../../packages/leads/src/intel/monitor";
import { fairOrder } from "../../../../packages/outreach/src/index";
import { verifyUnsubscribeToken } from "../../../../packages/messaging/src/tokens";
import { cleanPageRules, cleanSiteBands, countSessions, foldEvents, normalisePath, pageKindOf, parseRelayEvent, siteSignalsForVisitor, type RelayEvent, type VisitorAction, type VisitorDayView } from "../../../../packages/leads/src/site/index";
import { companyDomainFromEmail } from "../../../../packages/leads/src/website-fallback";
// The outreach engine's sending side (outreach-send.json). buildMime writes through @climbos/platform/mail, which Node
// resolves to nodemailer; the window (and so the Rust port) uses the platform's own writer, mail.ts.
import { buildMime, newMessageId, parseMime } from "../../../worker/src/outreach/mime";
import { envelopeRecipients } from "../../../worker/src/outreach/imap";
import { htmlToText, quotedPrintable } from "../../../../packages/platform/src/mail";
import {
  blocklistQuery, blocks, checkDomain, hostFromMx, inWindow, isTimeZone, localParts, mailboxCap, nextOpenAll, nextSendAfter, nextWindowOpen, pickCampaign, pickLead, pickVariant,
  preSendChecks, readBlocklistAnswer, renderEmail, resolveSettings, spin, startOfLocalDay, warmupCeiling, warmupProgress, type BlocklistConfig, type CampaignSettings, type Resolver, type SendWindow,
} from "../../../../packages/outreach/src/index";
import { openPixel, rewriteLinks, siteClickId, textToHtml, trackingToken } from "../../../../packages/outreach/src/tracking";
// Reading replies and bounces (outreach-sync.json).
import { detectAutoReply, draftPrompt, draftProblem, labelPrompt, looksLikeBounce, parseLabel, replyText, ruleLabel, type AutoReply, type DraftContext } from "../../../../packages/outreach/src/replies";
import { parseBounce } from "../../../../packages/outreach/src/dsn";
// Warm-up pairing and text (outreach-warmup.json).
import { engagementFor, pickPartner, rampToday, warmupEmail, warmupReply, type PoolMailbox } from "../../../../packages/outreach/src/warmup";
import { seededRandom } from "../../../../packages/outreach/src/hash";
// DMARC aggregate reports (outreach-dmarc.json).
import { unpackReport } from "../../../worker/src/outreach/deliverability";
import { parseDmarcReport, summariseDmarc, type DmarcReport } from "../../../../packages/outreach/src/dmarc";
// Mailbox health, pool warm-up stages and A/B winners (outreach-health.json).
import { autoPauseReason, healthScore, type HealthInput } from "../../../../packages/outreach/src/health";
import { decideWinner, type VariantResult, type WinnerOptions } from "../../../../packages/outreach/src/ab";
import { warmupDecision } from "../../../../packages/leads/src/outreach";
import { analyseExperiment, type AnalysisInput } from "../../../../packages/experiments/src/analysis";

// --- native-misc: ads (ads.json).
import { campaignDaysToFacts, googleInsightRows, metaInsightRows, metaObjective, metaSpendCap, metaTargeting, planGuard, recordingFetch, type CampaignPlan, type GuardCampaign } from "../../../../packages/ads/src/index";
import { formatMoney } from "../../../../packages/ads/src/money";
import { redactMetaToken } from "../../../../packages/ads/src/meta";
import { platformFor, type AccountRow } from "../../../worker/src/tasks/ads";
import { redactString } from "../../../worker/src/log";
import { composeEmails, firstEmailsThisRun, inSendWindow, itemStatusFromBridge, itemSteps, managedFromName, poolMailboxCap, warmupDecision, type BridgeLead, type OutreachStep } from "../../../../packages/leads/src/outreach";
import { buildMime as ownBuildMime, classifyThread, stableMessageId, type ThreadMessage } from "../../../worker/src/tasks/own-mailbox";
import { ordersToFacts } from "../../../../packages/commerce/src/facts";
import { productInsights, trimInsights } from "../../../../packages/commerce/src/insights";
import { fillCustomerTotals } from "../../../../packages/commerce/src/customers";
import { chargeToOrder, invoiceToOrder } from "../../../../packages/commerce/src/stripe";
import { wooDate, wooOrder } from "../../../../packages/commerce/src/woocommerce";
import { shopifyStatus } from "../../../../packages/commerce/src/shopify";
import type { Customer as CommerceCustomer, Order as CommerceOrder, Product as CommerceProduct } from "../../../../packages/commerce/src/types";
import { buildSnapshot } from "../../../../packages/insights/src/snapshot";
// --- end native-misc imports

vi.mock("@climbos/platform/mail", async () => await import("../../../../packages/platform/src/mail"));
import { eligibility, idempotencyKey, render, schedule, sendGuard, unsubscribeHeaders, unsubscribeToken, type Contact, type Journey, type Step } from "../../../../packages/messaging/src/index";

// Parity between the window's TypeScript tasks and their Rust ports (apps/mac/src-tauri/src/tasks): each fixture
// file holds inputs and the TypeScript's answers; the Rust tests (cargo test --lib tasks::) check that Rust gives the
// same answers for the same inputs. When TypeScript's behaviour changes on purpose, rewrite the answers with
// CLIMBOS_WRITE_PARITY=1 pnpm vitest run apps/mac/src/engine/rust-task-parity.test.ts, then make the Rust port match.

const DIR = join(__dirname, "../../src-tauri/src/tasks/fixtures");
const WRITE = process.env.CLIMBOS_WRITE_PARITY === "1";

type Case = { in: unknown; out: unknown };

/** The answer, or the error's message (the Rust ports return the same message). */
const orError = (fn: () => unknown) => {
  try {
    return fn();
  } catch (e) {
    return { error: (e as Error).message };
  }
};

const FUNCTIONS: Record<string, Record<string, (input: never) => unknown>> = {
  "messaging.json": {
    eligibility: (i: { contact: Contact; channel: "email" | "sms" | "whatsapp"; suppressed: boolean; sharedDomain?: boolean }) =>
      eligibility(i.contact, i.channel, { suppressed: i.suppressed, ...(i.sharedDomain === undefined ? {} : { sharedDomain: i.sharedDomain }) }),
    sendGuard: (i: { sent: number; bounced: number; complaints: number; windowHours: number; limits: Record<string, number> }) => sendGuard(i, i.limits),
    render: (i: { step: Step; vars: Record<string, string> }) => orError(() => render(i.step, i.vars)),
    idempotencyKey: ([workspaceId, journeyId, contactId, stepId]: string[]) => idempotencyKey({ workspaceId: workspaceId!, journeyId: journeyId!, contactId: contactId!, stepId: stepId! }),
    unsubscribeToken: ([secret, ws, contact]: string[]) => orError(() => unsubscribeToken(secret!, ws!, contact!)),
    unsubscribeHeaders: (url: string) => orError(() => unsubscribeHeaders(url)),
    // Rust checks these on a database (its local time comes from Postgres): journeys.rs schedule_parity.
    schedule: (i: { journey: Journey; startedAt: string; progress: { stepId: string; sentAt: string; opened?: boolean }[]; purchased: boolean; now: string }) => {
      const p = schedule(i.journey, new Date(i.startedAt), i.progress, { purchased: i.purchased }, new Date(i.now));
      return { due: p.due?.id ?? null, at: p.at?.toISOString() ?? null, done: p.done };
    },
  },
  "webhooks.json": {
    isPrivateAddress: (ip: string) => isPrivateAddress(ip),
    checkWebhookUrl: (url: string) => checkWebhookUrl(url),
    signWebhook: ([secret, id, ts, body]: [string, string, string, string]) => {
      try {
        return signWebhook(secret, id, ts, body);
      } catch {
        return null;
      }
    },
    // The Rust port sends jsonb's text without its spaces; that must be what JSON.stringify(JSON.parse(text)) gives.
    compact: (text: string) => JSON.stringify(JSON.parse(text)),
  },
  "alert-digest.json": {
    digestEmail: (i: { items: DigestItem[]; name: string | null; appUrl: string }) => digestEmail(i.items, { name: i.name, appUrl: i.appUrl }),
  },
  "intel-alerts.json": {
    cleanAlertRules: (raw: unknown) => cleanAlertRules(raw),
    highFloor: (raw: unknown) => cleanBands(raw).high,
    intentStreakStart: (i: { history: { day: string; intent: number | null }[]; today: string; current: number; highFloor: number }) =>
      intentStreakStart(i.history, i.today, i.current, i.highFloor),
    buildAlerts: (i: { rules: unknown; monitor: unknown; keywords: string[]; watchOff: string[]; candidates: Omit<AlertCandidates, "recentJumps"> & { recentJumps: string[] } }) =>
      buildAlerts({ ...i.candidates, recentJumps: new Set(i.candidates.recentJumps) }, { rules: cleanAlertRules(i.rules), monitor: cleanMonitor(i.monitor), keywords: i.keywords, watchOff: new Set(i.watchOff) }),
  },
  "unsubscribes.json": {
    verifyUnsubscribeToken: ([secret, token]: [string, string]) => verifyUnsubscribeToken(secret, token),
  },
  "outreach.json": {
    fairOrder: (i: { due: { mailboxId: string; workspaceId: string; dueAt: number }[]; limit: number }) => fairOrder(i.due, i.limit).map((d) => d.mailboxId),
  },
  "site.json": {
    normalisePath: (p: string) => normalisePath(p),
    pageKindOf: (i: { path: string; rules: unknown }) => pageKindOf(i.path, cleanPageRules(i.rules)),
    cleanPageRules: (raw: unknown) => cleanPageRules(raw),
    parseRelayEvent: (raw: unknown) => parseRelayEvent(raw),
    foldEvents: (i: { events: unknown[]; rules: unknown }) =>
      foldEvents(
        i.events.map(parseRelayEvent).filter((e): e is RelayEvent => e !== null),
        cleanPageRules(i.rules),
      ),
    countSessions: (i: { times: number[]; lastSeen: number | null }) => countSessions(i.times, i.lastSeen),
    cleanSiteBands: (raw: unknown) => cleanSiteBands(raw),
    siteSignalsForVisitor: (i: { views: VisitorDayView[]; actions: VisitorAction[]; bands: unknown; only: string[] | null }) =>
      siteSignalsForVisitor(i.views, i.actions, { bands: cleanSiteBands(i.bands), ...(i.only ? { only: new Set(i.only) } : {}) }),
    companyDomainFromEmail: (e: string) => companyDomainFromEmail(e),
    localeCompare: ([a, b]: [string, string]) => Math.sign(a.localeCompare(b)),
  },
  "outreach-send.json": {
    // The boundary is random: the fixture holds zeros in its place.
    // Extra headers as [name, value] pairs, so their order survives JSON on the Rust side.
    buildMime: async (i: Omit<Parameters<typeof buildMime>[0], "headers"> & { dateMs: number; headers?: [string, string][] }) => {
      try {
        const raw = (await buildMime({ ...i, headers: i.headers ? Object.fromEntries(i.headers) : undefined, date: new Date(i.dateMs) })).toString("utf8");
        return raw.replace(/----climbos-[0-9a-f]{24}/g, "----climbos-000000000000000000000000");
      } catch (e) {
        return { error: (e as Error).message };
      }
    },
    quotedPrintable: (t: string) => quotedPrintable(t),
    newMessageId: ([from, stable]: [string, string]) => newMessageId(from, stable),
    envelopeRecipients: (raw: string) => envelopeRecipients(Buffer.from(raw, "utf8")),
    spin: ([text, seed]: [string, string]) => spin(text, seed),
    pickVariant: (i: { step: Parameters<typeof pickVariant>[0]; seed: string; state: { winner?: "A" | "B" | "C" | "D" | "E" } | null }) => pickVariant(i.step, i.seed, i.state ?? undefined),
    renderEmail: (i: Parameters<typeof renderEmail>[0] & { unsubscribeUrl: string | null }) => renderEmail({ ...i, unsubscribeUrl: i.unsubscribeUrl ?? undefined }),
    firstBlock: (i: { subject: string; body: string; postalAddress: string; unsubscribeUrl: string | null }) => blocks(preSendChecks({ ...i, first: true }))[0]?.code ?? null,
    resolveSettings: (i: { settings: CampaignSettings | null; fallback: string | null }) => {
      const s = resolveSettings(i.settings, i.fallback);
      return {
        window: { days: s.window.days, startMinute: s.window.startMinute, endMinute: s.window.endMinute, timeZone: s.window.timeZone, recipientTime: s.window.recipientTime },
        dailyLimit: s.dailyLimit, providerMatching: s.providerMatching, textOnly: s.textOnly, trackOpens: s.trackOpens, trackClicks: s.trackClicks, allowRisky: s.allowRisky,
        subsequences: s.subsequences.map((x) => ({ label: x.label, steps: x.steps.length })),
      };
    },
    // The Rust port is handed the click id (Postgres's md5, public.site_click_id); the answer records it.
    rewriteLinks: (i: { body: string; secret: string; messageId: string; base: string; keep: string; siteDomains: string[] }) => ({
      body: rewriteLinks(i.body, { secret: i.secret, messageId: i.messageId, base: i.base, keep: (u) => u === i.keep, siteDomains: i.siteDomains }),
      clickId: siteClickId(i.messageId),
    }),
    openPixel: ([secret, messageId, base]: [string, string, string]) => openPixel({ secret, messageId, base }),
    textToHtml: (t: string) => textToHtml(t),
    hostFromMx: (mx: string[]) => hostFromMx(mx),
    pickLead: (i: { cands: Parameters<typeof pickLead>[0]; provider: "gmail" | "outlook"; lastDomain: string | null; providerMatching: boolean }) =>
      pickLead(i.cands, { provider: i.provider, lastDomain: i.lastDomain }, i.providerMatching)?.id ?? null,
    // JSON has no Infinity: null stands for a campaign without a daily limit.
    pickCampaign: (turns: { id: string; lastSentAt: number | null; remainingToday: number | null; approvedAt: number }[]) =>
      pickCampaign(turns.map((t) => ({ ...t, remainingToday: t.remainingToday ?? Number.POSITIVE_INFINITY })))?.id ?? null,
    mailboxCap: (i: { dailyLimit: number; platformMax: number; band: "healthy" | "watch" | "throttled" | "blocked" | null; warmupCeiling: number | null }) =>
      mailboxCap({ dailyLimit: i.dailyLimit, platformMax: i.platformMax, band: i.band ?? "healthy", warmupCeiling: i.warmupCeiling }),
    // engine.ts warmupGate (not exported), word for word.
    warmupGate: (i: { enabled: boolean; startedAt: number | null; slow: boolean; now: number; dailyLimit: number }) => {
      if (!i.enabled || !i.startedAt) return null;
      const p = warmupProgress(new Date(i.startedAt), new Date(i.now), i.slow);
      if (p.ready) return null;
      return warmupCeiling(p.day, 0, i.dailyLimit);
    },
    trackingToken: ([secret, messageId, kind, url]: [string, string, "o" | "c", string | null]) => trackingToken(secret, messageId, kind, url ?? undefined),
    localParts: ([at, tz]: [string, string | null]) => localParts(new Date(at), tz),
    inWindow: (i: { at: string; window: SendWindow }) => inWindow(new Date(i.at), i.window),
    nextWindowOpen: (i: { at: string; window: SendWindow }) => nextWindowOpen(new Date(i.at), i.window)?.toISOString() ?? null,
    nextOpenAll: (i: { at: string; windows: SendWindow[] }) => nextOpenAll(new Date(i.at), i.windows)?.toISOString() ?? null,
    startOfLocalDay: ([at, tz]: [string, string | null]) => startOfLocalDay(new Date(at), tz).toISOString(),
    nextSendAfter: (i: { at: string; min: number; random: number; rand: number[] }) => {
      let k = 0;
      return nextSendAfter(new Date(i.at), { minGapMinutes: i.min, randomGapMinutes: i.random }, () => i.rand[k++ % i.rand.length]!).toISOString();
    },
    isTimeZone: (tz: string) => isTimeZone(tz),
    // A resolver answering from a table: records, or a DNS error code (a missing name is ENODATA, as Node says).
    checkDomain: (i: { domain: string; providers: ("gmail" | "outlook")[]; tracking: { host: string; target: string } | null; records: Record<string, Record<string, unknown>> }) => {
      const answer = <T,>(kind: string, name: string): Promise<T> => {
        const v = i.records[kind]?.[name];
        if (Array.isArray(v)) return Promise.resolve(v as T);
        return Promise.reject(Object.assign(new Error(String(v ?? "ENODATA")), { code: typeof v === "string" ? v : "ENODATA" }));
      };
      const r: Resolver = { txt: (n) => answer("txt", n), mx: (n) => answer("mx", n), cname: (n) => answer("cname", n) };
      return checkDomain(r, { domain: i.domain, providers: i.providers, tracking: i.tracking });
    },
    blocklistQuery: (i: { target: string; list: BlocklistConfig; key: string | null }) => blocklistQuery(i.target, i.list, i.key),
    readBlocklistAnswer: (a: string[] | null) => readBlocklistAnswer(a),
  },
  // --- native-misc: ads (tasks/ads).
  "ads.json": {
    planGuard: (i: { campaigns: (Omit<GuardCampaign, "endAt"> & { endAt: string })[]; monthlyCap: { minor: number; currency: string } | null; monthSpentMinor: number; now: string }) =>
      planGuard({ campaigns: i.campaigns.map((c) => ({ ...c, endAt: new Date(c.endAt) })), monthlyCap: i.monthlyCap, monthSpentMinor: i.monthSpentMinor, now: new Date(i.now) }),
    formatMoney: ([minor, currency]: [number, string]) => formatMoney(minor, currency),
    metaTargeting: (audience: CampaignPlan["audience"]) => metaTargeting({ audience } as CampaignPlan),
    metaObjective: ([objective, pixel]: [CampaignPlan["objective"], string | null]) => orError(() => metaObjective(objective, pixel ?? undefined)),
    metaSpendCap: ([minor, currency]: [number, string]) => metaSpendCap(minor, currency) ?? null,
    metaInsightRows: (i: { rows: unknown[]; currency: string }) => metaInsightRows(i.rows, i.currency),
    googleInsightRows: (i: { rows: unknown[]; currency: string }) => googleInsightRows(i.rows, i.currency),
    campaignDaysToFacts: (i: { days: Parameters<typeof campaignDaysToFacts>[0]; currency: string }) => campaignDaysToFacts(i.days, i.currency),
    redactString: (s: string) => redactString(s),
    redactMetaToken: ([message, token]: [string, string]) => redactMetaToken(message, token),
    // ads_launch's dry run: the calls a launch (or a resume) would have made, or where it stopped.
    dryRunCalls: async (i: { account: AccountRow; plan: Omit<CampaignPlan, "startAt" | "endAt" | "urlTags"> & { startAt: string; endAt: string; urlTags: string | null }; resume: boolean; ids?: Record<string, unknown> }) => {
      const rec = recordingFetch();
      const plan: CampaignPlan = { ...i.plan, urlTags: i.plan.urlTags ?? undefined, startAt: new Date(i.plan.startAt), endAt: new Date(i.plan.endAt) };
      const fake = platformFor(i.account, "dry-run", rec.fetch, { googleDeveloperToken: "dry-run" });
      let error: string | null = null;
      try {
        if (i.resume) await fake.enable(i.ids ?? {});
        else await fake.launchPaused(plan).then((r) => fake.enable(r.ids));
      } catch (e) {
        error = (e as Error).message;
      }
      return JSON.parse(JSON.stringify({ calls: rec.calls, error }));
    },
  },
  // --- end native-misc
  // --- native-misc: openoutreach_sync (tasks/openoutreach).
  "openoutreach.json": {
    composeEmails: (i: { steps: OutreachStep[]; vars: Record<string, string>; footer: { senderName: string; postalAddress: string }; url: string | null }) =>
      composeEmails(i.steps, i.vars, i.footer, i.url ? { unsubscribeUrl: i.url } : {}),
    itemSteps: (i: { steps: OutreachStep[]; message: { subject: string; body: string } | null }) => itemSteps(i.steps, i.message),
    managedFromName: (s: string) => managedFromName(s),
    poolMailboxCap: ([daily_cap, warmup_stage, status]: [number, number, string]) => poolMailboxCap({ daily_cap, warmup_stage, status }),
    warmupDecision: (i: { warmup_stage: number; stage_changed_at: string; sent_7d: number; bounced_7d: number; opted_out_7d: number; now: string }) => warmupDecision({ ...i, now: new Date(i.now) }),
    inSendWindow: ([at, tz]: [string, string | null]) => inSendWindow(new Date(at), tz),
    firstEmailsThisRun: ([remaining, at, tz]: [number, string, string | null]) => firstEmailsThisRun(remaining, new Date(at), tz),
    itemStatusFromBridge: (l: BridgeLead) => itemStatusFromBridge(l),
    classifyThread: (i: { us: string; messages: ThreadMessage[] }) => classifyThread(i.messages, i.us),
    buildMime: (i: Parameters<typeof ownBuildMime>[0] & { date: string }) => orError(() => ownBuildMime({ ...i, date: new Date(i.date) })),
    stableMessageId: ([from, item, step]: [string, string, number]) => stableMessageId(from, item, step),
  },
  // --- end native-misc openoutreach
  // --- native-misc: commerce_sync (tasks/commerce).
  "commerce.json": {
    ordersToFacts: (i: { orders: CommerceOrder[] }) => ordersToFacts(i.orders),
    productInsights: (i: { orders: CommerceOrder[]; products: CommerceProduct[]; from: string | null; to: string | null; currency: string | null }) => {
      const full = productInsights(i.orders, i.products, { ...(i.from ? { from: i.from } : {}), ...(i.to ? { to: i.to } : {}), ...(i.currency ? { currency: i.currency } : {}) });
      return { full, trimmed: trimInsights(full) };
    },
    fillCustomerTotals: (i: { customers: CommerceCustomer[]; orders: CommerceOrder[] }) => fillCustomerTotals(i.customers, i.orders),
    buildSnapshot: (i: { orders: CommerceOrder[]; asOf: string; since: string; currency: string | null; partial: boolean }) => buildSnapshot(i.orders, i),
    chargeToOrder: (c: Parameters<typeof chargeToOrder>[0]) => chargeToOrder(c),
    invoiceToOrder: (c: Parameters<typeof invoiceToOrder>[0]) => invoiceToOrder(c),
    wooOrder: (o: Parameters<typeof wooOrder>[0]) => wooOrder(o),
    wooDate: (d: string) => wooDate(d),
    shopifyStatus: ([f, c]: [string | null, string | null]) => shopifyStatus(f, c),
  },
  // --- end native-misc commerce
  // Reading mail with the window's parser (postal-mime); the Rust port uses mail-parser.
  "outreach-parse.json": {
    parseMime: async (raw: string) => {
      const m = await parseMime(Buffer.from(raw, "utf8"));
      return { ...m, date: m.date?.toISOString() ?? null };
    },
    htmlToText: (html: string) => htmlToText(html),
  },
  "outreach-sync.json": {
    replyText: (body: string) => replyText(body),
    detectAutoReply: (i: { headers: Record<string, string>; subject: string; from: string; body: string }) => detectAutoReply(i.headers, i.subject, i.from, i.body),
    looksLikeBounce: ([from, subject, type]: string[]) => looksLikeBounce(from!, subject!, type),
    ruleLabel: (i: { text: string; auto: AutoReply }) => ruleLabel(i.text, { ...i.auto, why: null }),
    labelPrompt: (i: { reply: string; labels: { key: string; meaning: string }[] }) => labelPrompt(i.reply, i.labels),
    parseLabel: (i: { answer: string; allowed: string[] }) => parseLabel(i.answer, i.allowed),
    draftPrompt: (c: DraftContext) => draftPrompt(c),
    draftProblem: (i: { text: string; bookingUrl: string | null; maxWords: number }) => draftProblem(i.text, { bookingUrl: i.bookingUrl }, i.maxWords),
    parseBounce: (text: string) => parseBounce(text),
  },
  "outreach-warmup.json": {
    seededRandom: (seed: string) => {
      const r = seededRandom(seed);
      return [r(), r(), r(), r(), r()];
    },
    rampToday: (i: { day: number; target: number; slow: boolean; spamRecently: boolean; seed: string }) => rampToday(i),
    pickPartner: (i: { sender: PoolMailbox; pool: PoolMailbox[]; history: { recentPairs: string[]; domainCounts7d: Record<string, number>; usedToday: string[] }; rand: number[] }) => {
      let k = 0;
      const history = { recentPairs: new Set(i.history.recentPairs), domainCounts7d: new Map(Object.entries(i.history.domainCounts7d)), usedToday: new Set(i.history.usedToday) };
      return pickPartner(i.sender, i.pool, history, () => i.rand[k++ % i.rand.length]!)?.id ?? null;
    },
    engagementFor: (i: { token: string; inSpam: boolean; replyRate: number | null; recovering: boolean }) =>
      engagementFor(i.token, { inSpam: i.inSpam, ...(i.replyRate === null ? {} : { replyRate: i.replyRate }), recovering: i.recovering }),
    warmupEmail: (i: { seed: string; from: string; to: string }) => warmupEmail(i.seed, { from: i.from, to: i.to }),
    warmupReply: (i: { seed: string; subject: string; fromName: string }) => warmupReply(i.seed, i.subject, i.fromName),
  },
  "outreach-dmarc.json": {
    unpackReport: (i: { name: string; hex: string }) => unpackReport(i.name, Buffer.from(i.hex, "hex")),
    parseDmarcReport: (xml: string) => {
      const r = parseDmarcReport(xml);
      return r ? { ...r, begin: r.begin.toISOString(), end: r.end.toISOString() } : null;
    },
    summariseDmarc: (xmls: string[]) => summariseDmarc(xmls.map(parseDmarcReport).filter((r): r is DmarcReport => r !== null)),
  },
  "outreach-health.json": {
    healthScore: (h: HealthInput) => healthScore(h),
    autoPauseReason: (h: HealthInput) => autoPauseReason(h),
    warmupDecision: (i: { warmup_stage: number; stage_changed_at: string | null; sent_7d: number; bounced_7d: number; opted_out_7d: number; now: string }) =>
      warmupDecision({ ...i, stage_changed_at: i.stage_changed_at as string, now: new Date(i.now) }),
    analyseExperiment: (i: AnalysisInput) => analyseExperiment(i),
    decideWinner: (i: { results: VariantResult[]; options: WinnerOptions }) => decideWinner(i.results, i.options),
  },
  "notification-emails.json": {
    notificationEmail: (i: { title: string; body: string | null; link: string | null; name: string | null; appUrl: string }) =>
      notificationEmail({ id: "x", user_id: "u", kind: "k", email: "a@b.test", title: i.title, body: i.body, link: i.link, name: i.name }, i.appUrl),
  },
};

describe("Rust task parity fixtures", () => {
  it("every fixture file has its TypeScript functions", () => {
    const files = readdirSync(DIR).filter((f) => f.endsWith(".json"));
    expect(files.sort()).toEqual(Object.keys(FUNCTIONS).sort());
  });

  for (const [file, fns] of Object.entries(FUNCTIONS)) {
    it(`${file}: TypeScript gives the recorded answers`, async () => {
      const path = join(DIR, file);
      const fixture = JSON.parse(readFileSync(path, "utf8")) as Record<string, Case[]>;
      expect(Object.keys(fixture).sort()).toEqual(Object.keys(fns).sort());
      for (const [name, cases] of Object.entries(fixture)) {
        for (const c of cases) {
          // Some answers are promises (buildMime).
          const got = (await fns[name]!(c.in as never)) ?? null;
          if (WRITE) c.out = got;
          else expect(got, `${name}(${JSON.stringify(c.in)})`).toEqual(c.out);
        }
      }
      if (WRITE) writeFileSync(path, `${JSON.stringify(fixture, null, 1)}\n`);
    });
  }
});
