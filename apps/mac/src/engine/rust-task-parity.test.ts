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
// --- native-misc2: livoform_import (livoform.json).
import { normalise as insightsNormalise, sentences as insightsSentences, singular as insightsSingular, words as insightsWords } from "../../../../packages/insights/src/text";
import { feedbackSentiment } from "../../../../packages/insights/src/sentiment";
import { candidates as themeCandidates } from "../../../../packages/insights/src/themes";
import { analyseOne } from "../../../../packages/insights/src/feedback";
import { contactsToCreate, feedbackRows, livoformClientIdFrom, normaliseResponse, type LivoformQuestion, type LivoformResponse } from "../../../../packages/insights/src/livoform";
// --- end native-misc2 imports
// --- native-misc2 seo-crawl: site_audit's crawler (seo-crawl.json).
import { normalizeUrl, isSameOrigin, isAuditablePageUrl } from "../../../../packages/seo/src/url-utils";
import { normaliseSiteUrl, isCrawlableUrl, isPublicAddress } from "../../../../packages/seo/src/url-policy";
import { parseRobotsTxt, parseSitemapXml } from "../../../../packages/seo/src/discovery";
import { classifyFetch } from "../../../../packages/seo/src/classify-fetch";
import { finish as finishAudit, hasNoindex, linkHeaderCanonicals } from "../../../../packages/seo/src/audit";
import { runPageReporters } from "../../../../packages/seo/src/page-reporters";
import { brokenLinkDetails, findBrokenInternalLinks, findDuplicates, findOrphans } from "../../../../packages/seo/src/multipage-checks";
import { scoreSite } from "../../../../packages/seo/src/score";
import { parsePageSpeed } from "../../../../packages/seo/src/pagespeed";
import type { CrawledPage } from "../../../../packages/seo/src/crawled-page";
import type { Issue } from "../../../../packages/seo/src/types";
// --- end native-misc2 seo-crawl imports
// --- native-misc2 social: publish_due_posts (social.json).
import { countLength, findHashtags, findLinks, findMentions } from "../../../../packages/social/src/text";
import { adaptPost, mediaKind, validatePost, type Media as SocialMedia } from "../../../../packages/social/src/validate";
import { blueskyFacets } from "../../../../packages/social/src/publishers";
import { linkedinCommentary } from "../../../../packages/social/src/linkedin";
import { scrubTokens } from "../../../../packages/social/src/http";
import { parseCredentials } from "../../../../packages/social/src/credentials";
import type { Network as SocialNetwork } from "../../../../packages/social/src/rules";
// --- end native-misc2 social imports
// --- native-misc2 plan: site_audit's growth plan (plan.json).
import { buildPlan, validatePlan, type BusinessProfile as PlanBusinessProfile, type PageSpeed as PlanPageSpeed, type Plan as GrowthPlan, type SiteAudit as PlanSiteAudit } from "../../../../packages/plan/src/index";
import { planProfileFields, type PlanProfileRow } from "../../../../packages/leads/src/business-profile/plan";
// --- end native-misc2 plan imports

// --- native-misc2 seo-html: site_audit's HTML side (seo-html.json).
// htmlparser2 is @climbos/seo's dependency, not the Mac app's: imported through its package folder.
import { Parser as HtmlParser } from "../../../../packages/seo/node_modules/htmlparser2";
import { analyzeHtml } from "../../../../packages/seo/src/page-analyzer";
import { contactHref, contactIsEmpty, emptyContact, phoneDigits, phonesInText, readJsonLd, type PageContact } from "../../../../packages/seo/src/contact";
// --- end native-misc2 seo-html imports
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
  // --- native-misc2: livoform_import (tasks/livoform).
  "livoform.json": {
    normalise: (t: string) => insightsNormalise(t),
    sentences: (t: string) => insightsSentences(t),
    words: (t: string) => insightsWords(t),
    singular: (w: string) => insightsSingular(w),
    candidates: (tokens: string[]) => [...themeCandidates(tokens).entries()],
    feedbackSentiment: ([text, rating]: [string, number | null]) => {
      const s = feedbackSentiment(text, rating);
      return { value: s.value, label: s.label, score: s.text.score, words: s.text.words, comparative: s.text.comparative, normalised: s.text.normalised, hits: s.text.hits };
    },
    analyseOne: ([text, rating]: [string, number | null]) => analyseOne({ text, rating }),
    normaliseResponse: (i: { raw: unknown; questions: [string, LivoformQuestion][]; title: string | null }) => normaliseResponse(i.raw, new Map(i.questions), i.title),
    contactsToCreate: (i: { responses: LivoformResponse[]; known: string[] }) => contactsToCreate(i.responses, new Set(i.known)),
    feedbackRows: (i: { responses: LivoformResponse[]; known: [string, string][] }) => feedbackRows(i.responses, new Map(i.known)),
    livoformClientIdFrom: (env: Record<string, string>) => livoformClientIdFrom(env),
  },
  // --- end native-misc2 livoform
  // --- native-misc2 seo-crawl: site_audit's crawler (tasks/site_audit).
  "seo-crawl.json": {
    normalizeUrl: ([url, base, keep]: [string, string | null, boolean]) => normalizeUrl(url, base ?? undefined, { keepTrackingParams: keep }),
    isSameOrigin: ([url, origin]: [string, string]) => isSameOrigin(url, origin),
    isAuditablePageUrl: (url: string) => isAuditablePageUrl(url),
    normaliseSiteUrl: (url: string) => normaliseSiteUrl(url),
    isCrawlableUrl: (url: string) => isCrawlableUrl(url),
    isPublicAddress: (ip: string) => isPublicAddress(ip),
    robots: (i: { text: string | null; urls: string[]; ua: string }) => {
      const r = parseRobotsTxt("https://acme.test", i.text, i.ua);
      return { allowed: i.urls.map((u) => r.isAllowed(u)), sitemaps: r.sitemapUrls };
    },
    parseSitemapXml: ([body, finalUrl]: [string, string]) => orError(() => parseSitemapXml(body, finalUrl)),
    classifyFetch: ([status, mitigated, body]: [number, boolean, string]) => classifyFetch(status, mitigated, body),
    hasNoindex: (v: string | null) => hasNoindex(v),
    linkHeaderCanonicals: (v: string | null) => linkHeaderCanonicals(v),
    runPageReporters: (p: CrawledPage) => runPageReporters(p),
    findDuplicates: (pages: CrawledPage[]) => findDuplicates(pages),
    findBrokenInternalLinks: (pages: CrawledPage[]) => findBrokenInternalLinks(pages),
    brokenLinkDetails: (pages: CrawledPage[]) => brokenLinkDetails(pages),
    findOrphans: ([pages, home]: [CrawledPage[], string]) => findOrphans(pages, home),
    finish: (i: { pages: CrawledPage[]; site: [string, string][]; stopped: "done" | "page-limit" | "time-limit"; home: string }) => {
      const { url: _u, startedAt: _s, finishedAt: _f, ...rest } = finishAudit({ startedAt: new Date(0) }, "https://acme.test", i.pages, i.site.map(([issueType, pageUrl]) => ({ issueType, pageUrl })), i.stopped, i.home);
      return rest;
    },
    scoreSite: ([issues, pages]: [Pick<Issue, "severity" | "pages">[], number]) => scoreSite(issues as Issue[], pages),
    parsePageSpeed: ([body, strategy]: [unknown, "mobile" | "desktop"]) => parsePageSpeed(body, strategy),
  },
  // --- end native-misc2 seo-crawl
  // --- native-misc2 seo-html: site_audit's HTML parser, page analyzer and contact details (tasks/site_audit).
  "seo-html.json": {
    trace: (html: string) => {
      const out: unknown[] = [];
      const p = new HtmlParser({
        onopentag: (name, attribs) => out.push(["open", name, Object.entries(attribs)]),
        ontext: (t) => out.push(["text", t]),
        onclosetag: (name) => out.push(["close", name]),
      });
      p.write(html);
      p.end();
      return out;
    },
    analyzeHtml: (i: { url: string; html: string }) => analyzeHtml(i.html, i.url),
    phonesInText: (t: string) => phonesInText(t),
    contactHref: (h: string) => contactHref(h),
    readJsonLd: (t: string) => {
      const c = emptyContact();
      readJsonLd(t, c);
      return c;
    },
    phoneDigits: (s: string) => phoneDigits(s),
    contactIsEmpty: (c: PageContact) => contactIsEmpty(c),
  },
  // --- end native-misc2 seo-html
  // --- native-misc2 social: publish_due_posts (tasks/social).
  "social.json": {
    findLinks: (t: string) => findLinks(t),
    findHashtags: (t: string) => findHashtags(t),
    findMentions: (t: string) => findMentions(t),
    countLength: ([t, n]: [string, SocialNetwork]) => countLength(t, n),
    validatePost: ([t, n, m]: [string, SocialNetwork, SocialMedia[]]) => validatePost(t, n, m),
    adaptPost: ([t, n]: [string, SocialNetwork]) => adaptPost(t, n),
    blueskyFacets: async (t: string) => blueskyFacets(t),
    linkedinCommentary: (t: string) => linkedinCommentary(t),
    scrubTokens: (t: string) => scrubTokens(t),
    mediaKind: (m: SocialMedia) => mediaKind(m),
    parseCredentials: ([n, raw]: [SocialNetwork, string]) => orError(() => parseCredentials(n, raw)),
  },
  // --- end native-misc2 social
  // --- native-misc2 plan: site_audit's growth plan (tasks/site_audit/plan.rs, profile.rs).
  "plan.json": {
    buildPlan: (i: { audit: PlanSiteAudit; profile: PlanBusinessProfile; pageSpeed: PlanPageSpeed | null; now: string }) =>
      buildPlan({ audit: i.audit, profile: i.profile, pageSpeed: i.pageSpeed, now: new Date(i.now) }),
    validatePlan: (i: { plan: GrowthPlan; audit: PlanSiteAudit; pageSpeed: PlanPageSpeed | null; profile: PlanBusinessProfile }) =>
      validatePlan(i.plan, i.audit, { pageSpeed: i.pageSpeed, profile: i.profile }),
    planProfileFields: (row: PlanProfileRow | null) => planProfileFields(row),
  },
  // --- end native-misc2 plan
  // Reading mail with the window's parser (postal-mime); the Rust port uses mail-parser.
  "outreach-parse.json": {
    parseMime: async (raw: string) => {
      const m = await parseMime(Buffer.from(raw, "utf8"));
      return { ...m, date: m.date?.toISOString() ?? null };
    },
    htmlToText: (html: string) => htmlToText(html),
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
