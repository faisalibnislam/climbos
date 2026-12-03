import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { checkWebhookUrl, isPrivateAddress, signWebhook } from "../../../../packages/webhooks/src/index";
import { notificationEmail } from "../../../worker/src/tasks/notification-emails";
import { buildAlerts, cleanAlertRules, digestEmail, intentStreakStart, type AlertCandidates, type DigestItem } from "../../../../packages/leads/src/intel/alerts";
import { cleanBands } from "../../../../packages/leads/src/intel/bands";
import { cleanMonitor } from "../../../../packages/leads/src/intel/monitor";
// --- native-intel-A: the news, job board, tender and mention watches (news-watch.json, job-boards.json, tenders.json, mentions.json).
import { alertArticles, cleanAlertFeeds, signalsForCompanies, unwrapGoogleLink, type WatchedCompany } from "../../../../packages/leads/src/news-watch";
import { articleMatch, classifyHeadline, gdeltQueryUrl, gdeltUrl, headlineNames, newsDate, newsQueryName, newsSignals, parseGdelt, type NewsArticle } from "../../../../packages/leads/src/signals-news";
import { filerKey, type RegisterCompany } from "../../../../packages/leads/src/signals-registers";
import { parseFeed, type Feed } from "../../../../packages/leads/src/feeds";
import { boardSignals, matchPostings, parseRemoteOk, parseUsajobs, parseUsajobsKey, type BoardCompany, type BoardPosting } from "../../../../packages/leads/src/job-boards";
import { legalNameKey } from "../../../../packages/leads/src/gleif";
import { titleKey } from "../../../../packages/leads/src/profile/needs";
import { needSignals } from "../../../../packages/leads/src/profile/aggregate";
import { boardPosts, ruleJobNeeds } from "../../../worker/src/profiles";
import { buyerMatches, formatBudget, matchTender, parseContractsFinderOpen, parseFindATender, parseSamGov, parseTed, samSearchUrl, tedQuery, tenderDate, tenderSignal, type Tender } from "../../../../packages/leads/src/intel-sources/tenders";
import { sameCompanyName } from "../../../../packages/leads/src/gov-awards";
import { tenderFrom } from "../../../worker/src/tasks/tender-watch";
import { afterDate, companyMentionQueries, companyMentionSignals, marketMentions, mentionUrlKey, namesCompany, topicQueries, type TopicQuery } from "../../../../packages/leads/src/intel-sources/mentions";
import { competitorsToWatch } from "../../../../packages/leads/src/intel/monitor";
// --- end native-intel-A
// --- native-intel2-A imports
import { parseDocument as a2ParseDocument } from "../../../../packages/leads/node_modules/htmlparser2";
import type { AnyNode as A2Node, Element as A2Element } from "../../../../packages/leads/node_modules/domhandler";
import { getElementsByTagName as a2ByTag, textContent as a2TextContent } from "../../../../packages/leads/node_modules/domutils";
import { cleanEmail as a2CleanEmail, countryFromHost as a2CountryFromHost, decodeCfEmail as a2DecodeCfEmail, deobfuscate as a2Deobfuscate, extractPage as a2ExtractPage, looksLikeName as a2LooksLikeName, normaliseCountry as a2NormaliseCountry, normalisePhone as a2NormalisePhone, socialFromUrl as a2SocialFromUrl, type PageLink as A2PageLink } from "../../../../packages/leads/src/extract";
import { isHtml as a2IsHtml, looksLikeBotWall as a2LooksLikeBotWall, watchPagesFromLinks as a2WatchPagesFromLinks } from "../../../../packages/leads/src/website";
import { normalisePageText as a2NormalisePageText } from "../../../../packages/leads/src/watch";
import { looksClientRendered as a2LooksClientRendered } from "../../../../packages/leads/src/render";
import { githubLinksIn as a2GithubLinksIn } from "../../../../packages/leads/src/company-sources";
/** parseDocument's tree as plain data: ["#text", data], ["#comment", data], ["#pi", name, data] or [name, attribs, children]. */
const a2Tree = (nodes: A2Node[]): unknown[] =>
  nodes.map((n) => {
    if (n.type === "text") return ["#text", (n as unknown as { data: string }).data];
    if (n.type === "comment") return ["#comment", (n as unknown as { data: string }).data];
    if (n.type === "directive") return ["#pi", (n as unknown as { name: string }).name, (n as unknown as { data: string }).data];
    const el = n as A2Element;
    return [el.name, Object.entries(el.attribs), a2Tree(el.children)];
  });
// --- end native-intel2-A imports
// --- native-intel2-B imports
import { braveNews, detectNews, newsSearchFor, serperNews, type NewsClass } from "../../../../packages/leads/src/signals-news";
import { createWebSearch, dataForSeoGet, dataForSeoPost, memorySearchCache, parseDataForSeoNews, searchCacheKey } from "../../../../packages/leads/src/web-search";
const dfsLogin = { login: "me@example.test", password: "pw" };
// --- end native-intel2-B imports
// --- native-intel2-C imports
import { crtShSignals, crtShState, parseCrtSh, subdomainMeaning, type CertName, type CrtShState } from "../../../../packages/leads/src/crtsh";
import { detectDnsTools, dnsHosts, dnsToolSignals, mergeDnsTech, spfDomains, type DnsTool } from "../../../../packages/leads/src/dns-tools";
import { mergeGithubTech } from "../../../../packages/leads/src/github-org";
import {
  formatAmount as govFormatAmount, govCountry, govNameKeys, govNames, govSignals, govState, parseContractsFinder, parseUsAwards, parseUsRecipients, pickUsRecipient, usAwardsQuery,
  type GovAward, type GovCompany, type GovState, type MatchQuality, type UsRecipient,
} from "../../../../packages/leads/src/gov-awards";
import { hackerNewsSignals, hackerNewsState, launchName, onDomain, parseDomainStories, parseHiringPosts, parseHiringThreads, parseNamedLaunches, type HnReading, type HnState } from "../../../../packages/leads/src/hackernews";
import type { Tech } from "../../../../packages/leads/src/types";
// --- end native-intel2-C imports
// --- native-intel2-D imports
import { buildRules as tdBuildRules, compilePattern as tdCompilePattern, detectStack as tdDetectStack, ruleCounts as tdRuleCounts, toolGroupFor as tdToolGroupFor } from "../../../../packages/leads/src/tools";
import { detectTech as tdDetectTech, detectTechEvidence as tdDetectTechEvidence } from "../../../../packages/leads/src/tech";
import { extractVersions as tdExtractVersions } from "../../../../packages/leads/src/tech-versions";
import { versionStatus as tdVersionStatus } from "../../../../packages/leads/src/tech-lifecycle";
import { requiredText as tdRequiredText, type RawData as TdRawData } from "../../../../packages/leads/src/fingerprints";
// --- end native-intel2-D imports
// --- native-intel2-E imports
import {
  feedUrl as hiringFeedUrl, findHiringJobs as hiringFindJobs, parseAshby, parseBambooHr, parseBreezy, parseGreenhouse, parseLever, parsePersonioXml, parsePinpoint, parseRecruitee, parseSmartRecruiters,
  parseTeamtailorRss, parseWorkable, parseWorkday,
} from "../../../../packages/leads/src/hiring";
import { jobPosts as needsJobPosts } from "../../../worker/src/profiles";
import { dedupePosts as needsDedupePosts, type JobPostInput as NeedsPost } from "../../../../packages/leads/src/profile/needs";
import { findQuote as needsFindQuote } from "../../../../packages/leads/src/profile/evidence";
import { labelledTitles as needsLabelledTitles } from "../../../../packages/leads/src/models/titles";
import { politeMap as needsPoliteMap } from "../../../../packages/leads/src/polite";
// --- end native-intel2-E imports
// --- native-intel2-F imports
import { execRole as f2ExecRole, teamChanges as f2TeamChanges, teamExecs as f2TeamExecs, type TeamExec as F2TeamExec, type TeamState as F2TeamState } from "../../../../packages/leads/src/intel-sources/leadership";
import { feedLinksFromHtml as f2FeedLinksFromHtml, feedSignals as f2FeedSignals, feedState as f2FeedState, type Feed as F2Feed } from "../../../../packages/leads/src/feeds";
import {
  cdxUrl as f2CdxUrl, contentText as f2ContentText, parseCdx as f2ParseCdx, readWayback as f2ReadWayback, summariseCaptures as f2SummariseCaptures, waybackDate as f2WaybackDate,
  waybackSignals as f2WaybackSignals, waybackState as f2WaybackState, withoutSiteWide as f2WithoutSiteWide,
  type Capture as F2Capture, type PageHistory as F2PageHistory, type PageText as F2PageText, type WatchedPage as F2WatchedPage,
} from "../../../../packages/leads/src/wayback";
import { readSitePages as f2ReadSitePages, runFeedsSource as f2RunFeedsSource } from "../../../../packages/leads/src/company-sources";
import type { FetchLike as F2FetchLike } from "../../../../packages/leads/src/http";
/** A recorded answer: [part of the URL, status, body, content type]; the first that matches answers, else 404. */
type F2Answer = [string, number, string, string];
const f2Fetch = (answers: F2Answer[]) => {
  const requests: string[] = [];
  const fetch = (async (url: string) => {
    requests.push(String(url));
    const a = answers.find(([k]) => String(url).includes(k));
    return new Response(a ? a[2] : "", { status: a ? a[1] : 404, headers: { "content-type": a ? a[3] : "text/plain" } });
  }) as unknown as F2FetchLike;
  return { fetch, requests };
};
// --- end native-intel2-F imports
// --- native-intel2-G imports
import {
  accountIsCompany as ghAccountIsCompany, contributorCount as ghContributorCount, githubCandidates as ghCandidates, githubSignals as ghSignals, githubState as ghState, githubTech as ghTech,
  parseAccount as ghParseAccount, parseRepos as ghParseRepos, readGitHub as ghRead, summariseRepos as ghSummariseRepos, topLanguages as ghTopLanguages,
  type GitHubAccount, type GitHubCandidate, type GitHubReading, type GitHubRepo, type GitHubState,
} from "../../../../packages/leads/src/github-org";
import {
  competitorMentions as cpCompetitorMentions, competitorToolSignals as cpCompetitorToolSignals, complianceSignals as cpComplianceSignals, detectCertifications as cpDetectCertifications,
  isSecurityTxt as cpIsSecurityTxt, readCompliance as cpReadCompliance, type ComplianceReading, type ComplianceState,
} from "../../../../packages/leads/src/intel-sources/compliance";
// --- end native-intel2-G imports
// --- native-intel2-H imports
import { snapshotSite as h2SnapshotSite } from "../../../../packages/leads/src/watch";
import { websiteBoard as h2WebsiteBoard } from "../../../../packages/leads/src/hiring";
import { hostOf as h2HostOf } from "../../../../packages/leads/src/pattern";
import type { FetchLike as H2FetchLike } from "../../../../packages/leads/src/http";
// --- end native-intel2-H imports
import { fairOrder } from "../../../../packages/outreach/src/index";
// --- native-intel-B: infra_check, funding_search and digital_estimates (infra.json, form-d.json, digital.json).
import { assertPublicUrl, isPrivateAddress as isPrivateLeadAddress, type FetchLike } from "../../../../packages/leads/src/http";
import { loadRobots, normaliseStart, sameSite } from "../../../../packages/leads/src/website";
import { cdnOf, infraFromHome, infraSignals, parseHsts, parsePeerCertificate, parseSans, serverOf, subdomainsFrom, type InfraReading } from "../../../../packages/leads/src/infra";
import {
  findRecentlyFunded, formDFilingUrl, formDSearchUrl, formDTextQuery, formDXmlUrl, industryGroupOf, latestPerIssuer, parseFormDSearch, parseFormDXml, validSecUserAgent, windowDates, type FormDQuery,
} from "../../../../packages/leads/src/form-d";
import { fundingLabel, readFundingQuery } from "../../../worker/src/tasks/funding-search";
import { fundingSearchCacheKey } from "../../../worker/src/cache-keys";
import { parseDataForSeoKey } from "../../../../packages/leads/src/web-search";
import { dataForSeoClient, dataForSeoEstimates, dataForSeoFits, targetDomain } from "../../../../packages/leads/src/intel-sources/dataforseo";
import { SourceError, retryAfterMs, withoutQueries } from "../../../../packages/leads/src/intel-sources/adapter";

/** A fetch answering from a fixture by a key the request maps to, recording each request's address and headers. */
const answering = (answers: Record<string, { status: number; body: string }>, keyOf: (url: URL, body: string | undefined) => string, sent: unknown[]) =>
  (async (input: string, init?: RequestInit) => {
    const url = new URL(String(input));
    const body = typeof init?.body === "string" ? init.body : undefined;
    sent.push({ method: init?.method ?? "GET", url: url.href, headers: Object.entries((init?.headers ?? {}) as Record<string, string>).sort(([a], [b]) => (a < b ? -1 : 1)), body: body ?? null });
    const a = answers[keyOf(url, body)] ?? { status: 404, body: "" };
    return new Response(a.body, { status: a.status });
  }) as unknown as FetchLike;
// --- end native-intel-B
import { verifyUnsubscribeToken } from "../../../../packages/messaging/src/tokens";
// --- native-intel-C: intent_watch's detectors (intent-watch.json).
import { applies, backoffWeeks, type IntentTarget } from "../../../worker/src/tasks/intent-watch";
import { detectDirectorChanges, detectNpiExpansion, detectSecSignals, money as secMoney, parseSecSearch, pickFiler, secSearchUrl, usStateOf } from "../../../../packages/leads/src/signals-registers";
import { mayBeUsCompany } from "../../../../packages/leads/src/edgar";
import { npiKindFor } from "../../../../packages/leads/src/npi";
import { tidyName } from "../../../../packages/leads/src/public-records";
import { officerHash, registerChanges, type RegisterReading } from "../../../../packages/leads/src/registry-match";
import { brregClient, brregRead, brregRole } from "../../../../packages/leads/src/brreg";
import { rechercheClient, rechercheRead } from "../../../../packages/leads/src/recherche-entreprises";
import { prhClient, prhRead } from "../../../../packages/leads/src/prh";
import { abrClient, abrRead } from "../../../../packages/leads/src/abr";
import { financialClient, financialSignals, ixNumber, parseAccountsFilings, parseIxbrlAccounts, parseSecConcept, readChFinancials, readSecFinancials, type ReportedFigure } from "../../../../packages/leads/src/intel-sources/financials";
type FakeAnswer = { status?: number; body: string };
/** A fetch that answers by the first key the URL contains (404 otherwise) and records each request. */
const fakeFetch = (answers: [string, FakeAnswer][], log: { url: string; method: string; headers: Record<string, string> }[]) =>
  (async (url: string, init?: RequestInit) => {
    log.push({ url, method: init?.method ?? "GET", headers: { ...(init?.headers as Record<string, string>) } });
    const a = answers.find(([k]) => url.includes(k))?.[1] ?? { status: 404, body: "" };
    return new Response(a.body, { status: a.status ?? 200 });
  }) as unknown as typeof fetch;
const noSleep = async () => {};
/** The answer and the requests made, or the error's message. */
const recorded = async (fn: (fetch: typeof globalThis.fetch) => Promise<unknown>, answers: [string, FakeAnswer][]) => {
  const log: { url: string; method: string; headers: Record<string, string> }[] = [];
  try {
    return { out: (await fn(fakeFetch(answers, log))) ?? null, requests: log };
  } catch (e) {
    return { error: (e as Error).message, requests: log };
  }
};
// --- end native-intel-C
import { cleanPageRules, cleanSiteBands, countSessions, foldEvents, normalisePath, pageKindOf, parseRelayEvent, siteSignalsForVisitor, type RelayEvent, type VisitorAction, type VisitorDayView } from "../../../../packages/leads/src/site/index";
import { companyDomainFromEmail } from "../../../../packages/leads/src/website-fallback";
// --- native-intel-D: the weekly site and job-board watch's rules (watch-signals.json).
import { changeSnippet, cleanPageText, hashBasis, hashText, pageChangeSignal, type PageSnapshot } from "../../../../packages/leads/src/watch";
import { detectAtsBoards, hiringSignal, newCitySignals, parseJobPostingsJsonLd, problemMatchSignals, summariseJobs, type AtsBoard, type HiringSummary, type Job } from "../../../../packages/leads/src/hiring";
import { matchJobs } from "../../../../packages/leads/src/intent/terms";
import { canonicalTool, diffTools, RULESET_VERSION, stackTech, toolSignals, versionSignals, type DetectedTool, type StoredTool } from "../../../../packages/leads/src/tools";
import { closedGaps, techGapSignals, type GapInput } from "../../../../packages/leads/src/intel/gaps";
// --- end native-intel-D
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

// --- native-intel: the intelligence engine (intel-engine.json).
import { intentTerms, termMatches, cleanWeights, learnWeights } from "../../../../packages/leads/src/intent/index";
import {
  buildCandidates, candidateScore, cleanProfiles, cleanScoreWeights, keepCited, matchTopicRules, offerRelevance, parseDetails, pickDecisionMaker, problemKey, profileFor,
  scoreCompany, signalFreshness, titleFits, trendOf, type Evidence, type Offer, type OppEvidence, type Topic,
} from "../../../../packages/leads/src/intel/index";
import { standardIndustry } from "../../../../packages/leads/src/clean/industries";
import { scoreStoredCompany, type LeadScore } from "../../../../packages/leads/src/score";
import { readLookalike } from "../../../../packages/leads/src/topics/similar";
import { profileMatchText } from "../../../../packages/leads/src/profile/profile";
import { buyerFitForOpportunities, profileTargets, signalRelevance, type TargetsInput } from "../../../../packages/leads/src/business-profile/index";
import { suggestProblems } from "../../../../packages/leads/src/models/problems";
import { checkExplanation, type ExplainInput, type ExplainRaw } from "../../../../packages/runs/src/ai/opportunity-explain";
import type { CompanyProfile } from "../../../../packages/leads/src/profile/types";
// --- end native-intel
// --- native-topics: topic groups and look-alikes (topics.json).
import {
  centreBy, centreMeans, checkGroupLabel, clusterVectors, companyTopicText, describeGroups, groupLabelPrompt, keepGroupIds, knnExact, labelFromTerms, linkGroupToTopic,
  lookalikes, minClusterSizeFor, nearestGroup, TermCounter, textLanguage, topicTextHash, topicTokens, type TopicSource,
} from "../../../../packages/leads/src/topics/index";
import type { Topic as IntelTopic } from "../../../../packages/leads/src/intel/index";
import { hashOf, rerankPercent, rerankPlan, type RerankStage } from "../../../../packages/leads/src/business-profile/index";
// --- end native-topics

// --- native-misc2 seo-html: site_audit's HTML side (seo-html.json).
// htmlparser2 is @climbos/seo's dependency, not the Mac app's: imported through its package folder.
import { Parser as HtmlParser } from "../../../../packages/seo/node_modules/htmlparser2";
import { analyzeHtml } from "../../../../packages/seo/src/page-analyzer";
import { contactHref, contactIsEmpty, emptyContact, phoneDigits, phonesInText, readJsonLd, type PageContact } from "../../../../packages/seo/src/contact";
// --- end native-misc2 seo-html imports
// --- native-enrich: the shared page text (page-text.json).
import { joinedText, pageText } from "../../../../packages/leads/src/models/text";
// --- native-enrich-sources imports
import { checkPhone, checkPhones, describePhoneCheck, phoneRegion } from "../../../../packages/leads/src/phones";
import { DNS_RULES, detectDnsTools, dnsHosts, dnsToolSignals, describeDnsTools, spfDomains } from "../../../../packages/leads/src/dns-tools";
import { parseCrtSh, subdomainMeaning, crtShSignals, crtShState, describeCrtSh } from "../../../../packages/leads/src/crtsh";
import { waybackDate, cdxUrl, parseCdx, summariseCaptures, waybackSignals, describeHistories, waybackState, contentText, withoutSiteWide } from "../../../../packages/leads/src/wayback";
import { govNameKeys, sameCompanyName as govSameCompanyName, govCountry, govNames, parseUsRecipients, pickUsRecipient, parseUsAwards, usAwardsQuery, parseContractsFinder, formatAmount, govSignals, govState, describeGov } from "../../../../packages/leads/src/gov-awards";
import { githubCandidates, parseAccount, parseRepos, contributorCount, accountIsCompany, topLanguages, summariseRepos, githubSignals, githubState, describeGitHub } from "../../../../packages/leads/src/github-org";
import { parseDomainStories, launchName, parseNamedLaunches, parseHiringThreads, parseHiringPosts, hackerNewsSignals, hackerNewsState, describeHackerNews } from "../../../../packages/leads/src/hackernews";
import { feedLinksFromHtml, feedSignals, feedState, describeFeeds } from "../../../../packages/leads/src/feeds";
import { applies as sourceApplies, siteInfoFromFacts } from "../../../../packages/leads/src/company-sources";
import { employeeRange, mergeFacts } from "../../../../packages/leads/src/facts";
import { nameSimilarity } from "../../../../packages/leads/src/company-names";
import { pickRegisterMatch, registerCountry } from "../../../../packages/leads/src/registry-match";
import { countryCode, gleifCountry, pickGleifMatch, formatGleifAddress, parseGleifRecord, gleifSearchPath } from "../../../../packages/leads/src/gleif";
import { websiteVariants, wikidataQuery, parseWikidata } from "../../../../packages/leads/src/wikidata";
import { isUkCompany, pickCompaniesHouseMatch, sicDescription, officerDisplayName, parseDirectors, parseCompaniesHouseProfile } from "../../../../packages/leads/src/companies-house";
import { parseTickers, matchTicker, parseSubmissions } from "../../../../packages/leads/src/edgar";
import { brregCandidates, parseBrregUnit } from "../../../../packages/leads/src/brreg";
import { rechercheCandidates, parseRecherche } from "../../../../packages/leads/src/recherche-entreprises";
import { prhCandidates, parsePrh } from "../../../../packages/leads/src/prh";
import { abrCandidates, parseAbrDetails } from "../../../../packages/leads/src/abr";
import { parseGreenhouse, parseLever, parseAshby, parseWorkable, parseSmartRecruiters, parseRecruitee, parsePersonioXml, parseTeamtailorRss, parseWorkday, parseBambooHr, parseBreezy, parsePinpoint, feedUrl, plainText as hiringPlainText } from "../../../../packages/leads/src/hiring";
import { parseCollinfo, cdxQueryUrl, parseCdxLines, pageKey, ccDate, describeArchive } from "../../../../packages/leads/src/commoncrawl";
import { nameFromDomain, companyNameFromTitle } from "../../../../packages/leads/src/web-discovery";
import { domainFromUrl } from "../../../../packages/leads/src/osm";
import { websiteFromValue, wikidataWebsiteQuery, domainFromEmails } from "../../../../packages/leads/src/website-fallback";
// --- end native-enrich-sources imports
// --- native-enrich-profiles: company_profile and profile_suggest (company-profile.json, profile-suggest.json).
import { extractPage } from "../../../../packages/leads/src/extract";
import { isHtml, looksLikeBotWall } from "../../../../packages/leads/src/website";
import { findQuote, looseText, snippet } from "../../../../packages/leads/src/profile/evidence";
import { linkKind, pickProfileLinks, profilePage } from "../../../../packages/leads/src/profile/pages";
import { ruleProfile } from "../../../../packages/leads/src/profile/rules";
import { grounded, parseQwenProfile, qwenText, summaryShape } from "../../../../packages/leads/src/profile/models";
import { mergeProfileFields, PROFILE_GATE, profileFresh } from "../../../../packages/leads/src/profile/profile";
import type { ProfileField as CompanyProfileField, ProfilePage } from "../../../../packages/leads/src/profile/types";
import { dedupe as dedupeSuggestions, parseModelSuggestions, rulesSuggest, snippetIn, sourceFromHtml, suggestionPrompt, alreadyInProfile, PASTED_URL, type ProfileSuggestion, type SourcePage } from "../../../../packages/leads/src/business-profile/suggest";
import { cleanField, cleanProfile, type ProfileField as BusinessProfileField } from "../../../../packages/leads/src/business-profile/types";
// --- end native-enrich-profiles imports
// --- native-enrich-leadsearch: Find's sources (lead-search.json).
import { boxIndex, buildOverpassQuery, categoryKey, isOnlineOnlyCategory, resolveSearchArea, searchOpenStreetMap, tagsForCategory, type SearchArea } from "../../../../packages/leads/src/osm";
import { mergeCompanies, normaliseName, phoneKey, sameBusiness, streetKey } from "../../../../packages/leads/src/merge";
import { flagFromOsmTags, flagFromOverture, flagProspects } from "../../../../packages/leads/src/prospect-flags";
import { businessName, entityLike, residentialAddress, usPhone, zip5 } from "../../../../packages/leads/src/public-records";
import { usLocalities } from "../../../../packages/leads/src/us-states";
import { buildNpiRequests, npiApplies, parseNpiResponse } from "../../../../packages/leads/src/npi";
import { buildLicenceQuery, licenceKindKey, licenceMatchFor, licenceTargets, LICENCE_CITIES, parseLicenceResponse } from "../../../../packages/leads/src/licences";
import { buildOvertureQuery, filesForBox, overtureMatchFor, overtureRowToCompany, type OvertureMatch, type OvertureRow } from "../../../../packages/leads/src/overture";
import type { Company } from "../../../../packages/leads/src/types";
import { centreOf } from "../../../worker/src/lead-sources";
import { leadSearchCacheKey } from "../../../worker/src/cache-keys";
const leadCity = (id: string) => LICENCE_CITIES.find((c) => c.id === id)!;
const leadErr = <T>(f: () => T) => {
  try {
    return f();
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
};
/** A fetch answering Nominatim with `first` (as its one result) and Overpass with `elements`. */
const leadFetch = (first: unknown, elements: unknown[]) =>
  (async (input: string) => {
    const url = new URL(String(input));
    if (url.host.includes("nominatim")) return new Response(JSON.stringify(first ? [first] : []), { status: 200 });
    return new Response(JSON.stringify({ elements }), { status: 200 });
  }) as unknown as typeof fetch;
// --- end native-enrich-leadsearch imports
// --- end native-enrich imports
// --- native-enrich-core: enrichment's pure parts (enrich-people.json, enrich-website.json, enrich-persist.json).
import { classifyEmail, normaliseNamePart, shapesFor } from "../../../../packages/leads/src/emails";
import { seniorityOf, splitName } from "../../../../packages/leads/src/names";
import { candidateEmails, inferEmailPattern, patternsMatching, hostOf } from "../../../../packages/leads/src/pattern";
import { matchEmailToPerson, nameFromAddress } from "../../../../packages/leads/src/people";
import { cleanEmail, deobfuscate, looksLikeName, normalisePhone, socialFromUrl } from "../../../../packages/leads/src/extract";
import { detectTech } from "../../../../packages/leads/src/tech";
import { fold, pickProfile } from "../../../../packages/leads/src/profile-search";
import { parseReacherKey } from "../../../../packages/leads/src/reacher";
import { betterContactCacheKey } from "../../../../packages/leads/src/bettercontact";
import { mergeDnsTech } from "../../../../packages/leads/src/dns-tools";
import { siteTopicText } from "../../../../packages/leads/src/topics/site-text";
import { enrichmentSentence, planEnrichmentWrite } from "../../../../packages/leads/src/persist";
import { hunterStatus } from "../../../../packages/leads/src/intel-sources/hunter";
import { providerStatus } from "../../../../packages/leads/src/intel-sources/email-providers";
// --- end native-enrich-core imports
// --- native-enrich-stack: tools.ts detectStack (stack.json).
import { createHash } from "node:crypto";
import { detectStack, webappanalyzerRules } from "../../../../packages/leads/src/tools";
import { compilePattern as stackCompile, parsePattern as stackParsePattern, requiredText as stackRequiredText, type FingerprintRule as StackRule } from "../../../../packages/leads/src/fingerprints";
import { extractVersions } from "../../../../packages/leads/src/tech-versions";
import { compareVersions, versionStatus } from "../../../../packages/leads/src/tech-lifecycle";
// --- end native-enrich-stack imports
// --- native-enrich-manual: enrich_now and intent_check_now's pure parts (manual-run.json).
import {
  ageDays as manualAgeDays, buildEstimate as manualBuildEstimate, CallAllowance as ManualCallAllowance, estimateRows as manualEstimateRows, freshText as manualFreshText, isFresh as manualIsFresh,
  outcome as manualOutcome, paidLine as manualPaidLine, paidOffText as manualPaidOffText, providerList as manualProviderList, readManualPayload, refusalText as manualRefusalText, runSentence as manualRunSentence,
  totalsOf as manualTotalsOf, uuids as manualUuids, type Estimate as ManualEstimate, type ManualKind, type PaidCalls as ManualPaidCalls, type PaidProvider as ManualPaidProvider, type PartKey as ManualPartKey,
  type ProviderBudget as ManualProviderBudget, type TargetResult as ManualTargetResult, type OutcomeStatus as ManualOutcomeStatus,
} from "../../../../packages/leads/src/manual-run";
// --- end native-enrich-manual imports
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

// --- native-runs: playbook_run (runs*.json), with @climbos/runs's fake world.
import { RUNS_FUNCTIONS } from "./runs-parity/index";
import { FUNCTIONS as RUNS_LEADS } from "./runs-parity/leads";
import { FUNCTIONS as RUNS_JOURNEYS } from "./runs-parity/journeys";
import { FUNCTIONS as RUNS_PAGES } from "./runs-parity/pages";
import { FUNCTIONS as RUNS_SITE } from "./runs-parity/site";
import { FUNCTIONS as RUNS_CONTENT } from "./runs-parity/content";
// --- end native-runs imports

const FUNCTIONS: Record<string, Record<string, (input: never) => unknown>> = {
  // --- native-runs
  "runs.json": RUNS_FUNCTIONS,
  "runs-leads.json": RUNS_LEADS,
  "runs-journeys.json": RUNS_JOURNEYS,
  "runs-pages.json": RUNS_PAGES,
  "runs-site.json": RUNS_SITE,
  "runs-content.json": RUNS_CONTENT,
  // --- end native-runs
  // --- native-intel-D
  "watch-signals.json": {
    cleanPageText: (x: string) => cleanPageText(x),
    hashPage: (i: { kind: PageSnapshot["kind"]; text: string }) => hashText(hashBasis(i.kind, i.text)),
    changeSnippet: (i: { before: string; after: string; minChars: number }) => changeSnippet(i.before, i.after, { minChars: i.minChars }),
    pageChangeSignal: (i: { prev: { hash: string; content: string } | null; next: PageSnapshot }) => pageChangeSignal(i.prev, i.next),
    summariseJobs: (i: { jobs: Job[]; board: AtsBoard; at: string; more: boolean; total: number | null }) => summariseJobs(i.jobs, i.board, i.at, i.more, i.total ?? undefined),
    hiringSignal: (i: { prev: HiringSummary | null; next: HiringSummary | null }) => hiringSignal(i.prev, i.next),
    newCitySignals: (i: { prev: HiringSummary | null; next: HiringSummary | null }) => newCitySignals(i.prev, i.next),
    matchJobs: (i: { keywords: string[]; offerings: string | null; jobs: Job[] }) => matchJobs(i.jobs, intentTerms({ keywords: i.keywords, offerings: i.offerings })),
    problemMatchSignals: (i: { keywords: string[]; offerings: string | null; jobs: Job[]; next: HiringSummary | null }) =>
      problemMatchSignals(matchJobs(i.jobs, intentTerms({ keywords: i.keywords, offerings: i.offerings })), i.next),
    canonicalTool: (xs: string[]) => xs.map(canonicalTool),
    diffTools: (i: { stored: StoredTool[]; now: DetectedTool[]; at: string; firstCheck: boolean; url: string | null; known: [string, string][] }) => {
      const c = diffTools(i.stored, i.now, { at: i.at, firstCheck: i.firstCheck, url: i.url, known: new Map(i.known) });
      return { started: c.started.map((t) => t.name), stopped: c.stopped, replaced: c.replaced.map((r) => ({ from: r.from, to: r.to })), rows: c.rows, renamed: c.renamed };
    },
    toolSignals: (i: { stored: StoredTool[]; now: DetectedTool[]; at: string; firstCheck: boolean; url: string | null; known: [string, string][] }) =>
      toolSignals(diffTools(i.stored, i.now, { at: i.at, firstCheck: i.firstCheck, url: i.url, known: new Map(i.known) }), { at: i.at, url: i.url }),
    versionSignals: (i: { stored: StoredTool[]; rows: StoredTool[]; at: string; url: string | null }) => versionSignals(i.stored, i.rows, { at: i.at, url: i.url }),
    stackTech: (tools: DetectedTool[]) => stackTech([], tools),
    techGapSignals: (i: GapInput) => techGapSignals(i),
    closedGaps: (groups: string[]) => closedGaps(groups),
    rulesetVersion: () => RULESET_VERSION,
    detectAtsBoards: (html: string) => detectAtsBoards(html),
    parseJobPostingsJsonLd: (i: { html: string; now: string }) => parseJobPostingsJsonLd(i.html, new Date(i.now)),
    // intel2-A
    parseTree: (html: string) => {
      const doc = a2ParseDocument(html);
      return { tree: a2Tree(doc.children), text: a2TextContent(doc) };
    },
    elementsByTag: (i: { html: string; tag: string }) => a2ByTag(i.tag, a2ParseDocument(i.html).children).map((e) => [e.name, a2TextContent(e)]),
    extractPage: (i: { html: string; url: string; country: string | null }) => a2ExtractPage(i.html, i.url, i.country),
    normalisePageText: (html: string) => a2NormalisePageText(html),
    watchPagesFromLinks: (i: { links: A2PageLink[]; home: string }) => a2WatchPagesFromLinks(i.links, new URL(i.home)),
    isHtml: (i: { headers: Record<string, string>; body: string }) => a2IsHtml(i.headers, i.body),
    looksLikeBotWall: (i: { status: number; html: string }) => a2LooksLikeBotWall(i.status, i.html),
    looksClientRendered: (html: string) => a2LooksClientRendered(html),
    githubLinksIn: (links: { href: string }[]) => a2GithubLinksIn(links),
    cleanEmail: (xs: string[]) => xs.map(a2CleanEmail),
    deobfuscate: (xs: string[]) => xs.map(a2Deobfuscate),
    decodeCfEmail: (xs: string[]) => xs.map(a2DecodeCfEmail),
    countryFromHost: (xs: string[]) => xs.map(a2CountryFromHost),
    normaliseCountry: (xs: (string | null)[]) => xs.map(a2NormaliseCountry),
    normalisePhone: (xs: { raw: string; country: string | null }[]) => xs.map((x) => a2NormalisePhone(x.raw, x.country)),
    socialFromUrl: (xs: string[]) => xs.map(a2SocialFromUrl),
    looksLikeName: (xs: string[]) => xs.map(a2LooksLikeName),
    // intel2-D
    // detectTools is detectStack(...).tools; the day is fixed so the lifecycle verdicts don't move.
    detectStack: (i: { html: string; headers: Record<string, string>; now: string }) => JSON.parse(JSON.stringify(tdDetectStack(i.html, i.headers, undefined, { now: new Date(i.now) }))),
    customRules: (i: { data: TdRawData; html: string; headers: Record<string, string>; now: string }) =>
      JSON.parse(JSON.stringify(tdDetectStack(i.html, i.headers, tdBuildRules(i.data), { now: new Date(i.now) }).tools)),
    detectTechEvidence: (i: { html: string; headers: Record<string, string> }) => tdDetectTechEvidence(i.html, i.headers),
    detectTech: (i: { html: string; headers: Record<string, string> }) => tdDetectTech(i.html, i.headers),
    extractVersions: (i: { html: string; headers: Record<string, string> }) => tdExtractVersions(i.html, i.headers),
    versionStatus: (i: { name: string; version: string; confidence: number; now: string }) => tdVersionStatus(i.name, i.version, i.confidence, new Date(i.now)),
    compilePattern: (i: { raw: string; texts: string[] }) => {
      const re = tdCompilePattern(i.raw);
      return re ? i.texts.map((t) => re.exec(t)?.[0] ?? null) : null;
    },
    requiredText: (src: string) => tdRequiredText(src),
    ruleCounts: () => tdRuleCounts(),
    toolGroupFor: ([name, category]: [string, string]) => tdToolGroupFor(name, category),
    // intel2-E
    feedUrl: (b: AtsBoard) => hiringFeedUrl(b) ?? null,
    parseGreenhouse: (i: { jobs: unknown; departments: unknown }) => parseGreenhouse(i.jobs, i.departments),
    parseLever: (b: unknown) => parseLever(b),
    parseAshby: (b: unknown) => parseAshby(b),
    parseWorkable: (b: unknown) => parseWorkable(b),
    parseSmartRecruiters: (b: unknown) => parseSmartRecruiters(b),
    parseRecruitee: (b: unknown) => parseRecruitee(b),
    parsePersonioXml: (x: string) => parsePersonioXml(x),
    parseTeamtailorRss: (x: string) => parseTeamtailorRss(x),
    parseWorkday: (b: unknown) => parseWorkday(b),
    parseBambooHr: (b: unknown) => parseBambooHr(b),
    parseBreezy: (b: unknown) => parseBreezy(b),
    parsePinpoint: (b: unknown) => parsePinpoint(b),
    jobPosts: (i: { jobs: Job[]; board: { provider: AtsBoard["provider"]; board_url: string } }) => needsJobPosts(i.jobs, i.board),
    dedupePosts: (posts: NeedsPost[]) => needsDedupePosts(posts),
    ruleNeeds: (i: { post: NeedsPost; employer: string | null }) => ruleJobNeeds([i.post], i.employer)[0],
    needSignals: (i: { posts: NeedsPost[]; at: string }) => needSignals(ruleJobNeeds(i.posts), { at: i.at }),
    findQuote: (i: { lines: string[]; quote: string }) => needsFindQuote(i.lines, i.quote),
    labelledTitles: () => {
      const l = needsLabelledTitles();
      return { count: l.length, first: l.slice(0, 8), last: l.slice(-8), sample: l.filter((_, n) => n % 400 === 0) };
    },
    politeMap: async (i: { items: { key: string; fail?: boolean }[]; concurrency: number; gapMs: number; stopAfter: number | null }) => {
      let started = 0;
      const sleeps: number[] = [];
      const results = await needsPoliteMap(
        i.items.map((it, n) => ({ ...it, n })),
        async (it) => {
          started++;
          if (it.fail) throw new Error(`broken ${it.n}`);
          return it.n;
        },
        { concurrency: i.concurrency, keyOf: (it) => it.key, gapMs: i.gapMs, sleep: async (ms) => void sleeps.push(ms), shouldStop: () => i.stopAfter !== null && started >= i.stopAfter },
      );
      return { results, sleeps: sleeps.length };
    },
    findHiringJobs: async (i: { boards: AtsBoard[]; answers: [string, number, string][]; now: string }) => {
      const requests: { method: string; url: string }[] = [];
      const fetch = (async (url: string, init?: RequestInit) => {
        requests.push({ method: init?.method ?? "GET", url: String(url) });
        const a = i.answers.find(([k]) => String(url).includes(k));
        return new Response(a ? a[2] : "", { status: a ? a[1] : 404 });
      }) as unknown as FetchLike;
      try {
        return { out: (await hiringFindJobs(i.boards, { fetch, now: () => new Date(i.now) })) ?? null, requests };
      } catch (e) {
        return { error: (e as Error).message, requests };
      }
    },
    // intel2-H
    // A scripted snapshotSite run: answers by exact address (404 otherwise), the waits, the requests and what onHome got.
    snapshotSite: async (i: { url: string; answers: [string, number, Record<string, string>, string][]; rendered: [string, string, string][] | null }) => {
      const requests: string[] = [];
      const waits: number[] = [];
      let onHome: unknown = null;
      const fetch = (async (url: string, init?: RequestInit) => {
        requests.push(`${init?.method ?? "GET"} ${url}`);
        const a = i.answers.find(([k]) => k === url);
        return new Response(a ? a[3] : "", { status: a ? a[1] : 404, headers: a ? a[2] : { "content-type": "text/html" } });
      }) as unknown as H2FetchLike;
      const rendered = i.rendered;
      const render = rendered
        ? async (url: string) => {
            const r = rendered.find(([k]) => k === url);
            return r ? { html: r[1], url: r[2] } : null;
          }
        : null;
      try {
        const out = await h2SnapshotSite(i.url, {
          fetch,
          sleep: async (ms) => void waits.push(ms),
          render,
          onHome: (html, headers) => {
            onHome = { length: html.length, headers };
          },
        });
        return { out: JSON.parse(JSON.stringify(out)), requests, waits, onHome };
      } catch (e) {
        return { error: (e as Error).message, requests, waits };
      }
    },
    websiteBoard: (url: string) => h2WebsiteBoard(url),
    // watch-signals.ts makeWatchSignals keyOf.
    watchKey: (t: { domain: string | null; website: string }) => (t.domain ? h2HostOf(t.domain) : t.website).toLowerCase(),
  },
  // --- end native-intel-D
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
  // --- native-intel-A
  "news-watch.json": {
    filerKey: (s: string) => filerKey(s),
    newsQueryName: (s: string) => newsQueryName(s),
    headlineNames: (i: { title: string; name: string }) => headlineNames(i.title, { name: i.name }),
    classifyHeadline: (t: string) => classifyHeadline(t),
    parseGdelt: (b: string) => parseGdelt(b),
    gdeltUrl: (i: { name: string; timespan?: string; max?: number }) => gdeltUrl(i.name, { timespan: i.timespan, max: i.max }),
    gdeltQueryUrl: (i: { phrase: string; timespan?: string; max?: number }) => gdeltQueryUrl(i.phrase, { timespan: i.timespan, max: i.max }),
    newsDate: (i: { s: string | null; now: number }) => newsDate(i.s, i.now),
    articleMatch: (i: { article: NewsArticle; company: RegisterCompany; corroborated: boolean }) => articleMatch(i.article, i.company, { corroborated: i.corroborated }),
    newsSignals: (i: { articles: NewsArticle[]; company: RegisterCompany; source: "gdelt"; now: number }) => newsSignals(i.articles, i.company, { source: i.source, now: i.now }),
    unwrapGoogleLink: (l: string) => unwrapGoogleLink(l),
    alertArticles: (f: Feed) => alertArticles(f),
    cleanAlertFeeds: (raw: string[]) => cleanAlertFeeds(raw),
    parseFeed: (i: { xml: string; url: string }) => parseFeed(i.xml, i.url),
    signalsForCompanies: (i: { articles: NewsArticle[]; companies: WatchedCompany[]; source: "gdelt"; now: number; extra: Record<string, unknown> }) =>
      Object.fromEntries(signalsForCompanies(i.articles, i.companies, { source: i.source, now: i.now, extra: i.extra })),
  },
  "job-boards.json": {
    legalNameKey: (s: string) => legalNameKey(s),
    parseRemoteOk: (body: unknown) => orError(() => parseRemoteOk(body)),
    parseUsajobs: (body: unknown) => parseUsajobs(body),
    parseUsajobsKey: (raw: string | null) => parseUsajobsKey(raw),
    matchPostings: (i: { postings: BoardPosting[]; companies: BoardCompany[] }) => Object.fromEntries(matchPostings(i.postings, i.companies)),
    boardSignals: (i: { matches: { posting: BoardPosting; byNameOnly: boolean }[]; at: string; max: number }) => boardSignals(i.matches, { at: i.at, max: i.max }),
    titleKey: (s: string) => titleKey(s),
    ruleJobNeeds: (i: { postings: BoardPosting[]; employer: string | null }) => ruleJobNeeds(boardPosts(i.postings), i.employer),
    needSignals: (i: { postings: BoardPosting[]; employer: string | null; at: string }) => needSignals(ruleJobNeeds(boardPosts(i.postings), i.employer), { at: i.at }),
  },
  "tenders.json": {
    tenderDate: (raw: unknown) => tenderDate(raw),
    samSearchUrl: (i: { key: string; from: string; to: string; page: number }) => samSearchUrl(i.key, i.from, i.to, i.page),
    parseSamGov: (body: unknown) => parseSamGov(body),
    tedQuery: (i: { from: string; phrases: string[] }) => tedQuery(i.from, i.phrases),
    parseTed: (body: unknown) => parseTed(body),
    parseFindATender: (body: unknown) => parseFindATender(body),
    parseContractsFinderOpen: (body: unknown) => parseContractsFinderOpen(body),
    matchTender: (i: { tender: Tender; keywords: string[] }) => matchTender(i.tender, intentTerms({ keywords: i.keywords })),
    buyerMatches: (i: { tender: Tender; companies: { id: string; names: string[] }[] }) => buyerMatches(i.tender, i.companies),
    formatBudget: (b: Tender["budget"]) => formatBudget(b),
    tenderSignal: (i: { tender: Tender; keywords: string[] }) => tenderSignal(i.tender, matchTender(i.tender, intentTerms({ keywords: i.keywords }))),
    tenderFrom: (i: { cursor: Record<string, unknown>; now: number }) => tenderFrom(i.cursor, i.now),
    sameCompanyName: (i: { names: string[]; candidate: string }) => sameCompanyName(i.names, i.candidate),
  },
  "mentions.json": {
    afterDate: (i: { now: number; days: number }) => afterDate(i.now, i.days),
    companyMentionQueries: (i: { name: string; now: number }) => companyMentionQueries(i.name, { now: i.now }),
    topicQueries: (i: { competitors: string[]; keywords: string[]; now: number }) => topicQueries({ competitors: i.competitors, terms: intentTerms({ keywords: i.keywords }), now: i.now }),
    mentionUrlKey: (u: string) => mentionUrlKey(u),
    namesCompany: (i: { title: string; snippet: string; name: string }) => namesCompany({ title: i.title, snippet: i.snippet }, i.name),
    companyMentionSignals: (i: { name: string; batches: Parameters<typeof companyMentionSignals>[1]; keywords: string[]; now: number }) =>
      companyMentionSignals(i.name, i.batches, { now: i.now, terms: intentTerms({ keywords: i.keywords }) }),
    marketMentions: (i: { query: TopicQuery; results: Parameters<typeof marketMentions>[1]; keywords: string[]; now: number }) => marketMentions(i.query, i.results, { now: i.now, terms: intentTerms({ keywords: i.keywords }) }),
    competitorsToWatch: (i: { monitor: unknown; all: { domain: string; name: string }[] }) => competitorsToWatch(cleanMonitor(i.monitor), i.all),
  },
  // --- end native-intel-A
  "unsubscribes.json": {
    verifyUnsubscribeToken: ([secret, token]: [string, string]) => verifyUnsubscribeToken(secret, token),
  },
  // --- native-intel-B
  "infra.json": {
    isPrivateAddress: (ip: string) => isPrivateLeadAddress(ip),
    assertPublicUrl: async (u: string) => {
      try {
        return (await assertPublicUrl(u, false)).href;
      } catch (e) {
        return { error: (e as Error).message };
      }
    },
    loadRobots: async (i: { origin: string; status: number; body: string; urls: string[] }) => {
      const r = await loadRobots(i.origin, (async () => new Response(i.body, { status: i.status })) as unknown as FetchLike, 1000);
      return { allowed: i.urls.map((u) => r.isAllowed(u)), crawlDelayMs: r.crawlDelayMs, unavailable: r.unavailable ?? null };
    },
    parseSans: (raw: string | null) => parseSans(raw ?? undefined),
    parsePeerCertificate: (i: { cert: Parameters<typeof parsePeerCertificate>[0]; authorized: boolean; error: string | null; protocol: string | null }) => parsePeerCertificate(i.cert, i.authorized, i.error, i.protocol),
    parseHsts: (v: string | null) => parseHsts(v),
    cdnOf: (h: Record<string, string>) => cdnOf(h),
    serverOf: (h: Record<string, string>) => serverOf(h),
    subdomainsFrom: (i: { domain: string; sources: Record<string, string[]> }) => subdomainsFrom(i.domain, i.sources),
    infraFromHome: (i: { home: Parameters<typeof infraFromHome>[0]; tls: InfraReading["tls"]; httpRedirects: boolean | null }) => infraFromHome(i.home, { tls: i.tls, httpRedirects: i.httpRedirects, subdomains: [] }),
    infraSignals: (i: { prev: { cdn: string | null } | null; now: InfraReading; at: string }) => infraSignals(i.prev, i.now, { at: i.at }),
    normaliseStart: (s: string) => normaliseStart(s),
    sameSite: ([a, b]: [string, string]) => sameSite(new URL(a), new URL(b)),
  },
  "form-d.json": {
    parseFormDXml: (x: string) => parseFormDXml(x),
    validSecUserAgent: (ua: string | null) => validSecUserAgent(ua),
    industryGroupOf: (t: string | null) => industryGroupOf(t),
    windowDates: (i: { days: number; now: string }) => windowDates(i.days, new Date(i.now)),
    formDTextQuery: (i: FormDQuery["industry"]) => formDTextQuery(i),
    formDSearchUrl: (i: { query: FormDQuery; now: string; from: number }) => formDSearchUrl(i.query, new Date(i.now), i.from),
    parseFormDSearch: (b: unknown) => orError(() => parseFormDSearch(b)),
    latestPerIssuer: (rows: { cik: string; filedOn: string; accession: string }[]) => latestPerIssuer(rows),
    formDXmlUrl: ([cik, acc]: [string, string]) => formDXmlUrl(cik, acc),
    formDFilingUrl: ([cik, acc]: [string, string]) => formDFilingUrl(cik, acc),
    readFundingQuery: (p: Record<string, unknown>) => orError(() => readFundingQuery(p)),
    fundingLabel: (q: Parameters<typeof fundingLabel>[0]) => fundingLabel(q),
    fundingSearchCacheKey: ([state, industry, days]: [string, string, number]) => fundingSearchCacheKey(state, industry, days),
    findRecentlyFunded: async (i: { query: FormDQuery; now: string; maxFilings: number; answers: Record<string, { status: number; body: string }> }) => {
      const sent: unknown[] = [];
      const fetch = answering(i.answers, (u) => (u.pathname.endsWith("primary_doc.xml") ? `xml:${u.pathname.split("/").at(-2)}` : `search:${u.searchParams.get("from") ?? 0}`), sent);
      try {
        const result = await findRecentlyFunded(i.query, { userAgent: "climbOS admin@climbos.app", fetch, now: () => new Date(i.now), sleep: async () => {}, gapMs: 0, maxFilings: i.maxFilings });
        return { result, sent };
      } catch (e) {
        return { error: (e as Error).message, sent };
      }
    },
  },
  "digital.json": {
    parseDataForSeoKey: (raw: string | null) => parseDataForSeoKey(raw),
    targetDomain: (d: string) => targetDomain(d),
    dataForSeoFits: ([spent, cap]: [number, number]) => dataForSeoFits(spent, cap),
    retryAfterMs: (i: { value: string | null; now: string }) => retryAfterMs(i.value ?? undefined, Date.parse(i.now)),
    withoutQueries: (m: string) => withoutQueries(m),
    dataForSeoEstimates: async (i: { domain: string; answers: Record<string, { status: number; body: string; headers?: Record<string, string> }[]> }) => {
      const sent: unknown[] = [];
      const left = Object.fromEntries(Object.entries(i.answers).map(([k, v]) => [k, [...v]]));
      const inner = answering({}, () => "", sent);
      const fetch = (async (input: string, init?: RequestInit) => {
        await inner(input, init);
        const a = left[new URL(input).pathname.replace(/^\/v3/, "")]?.shift() ?? { status: 404, body: "" };
        return new Response(a.body, { status: a.status, headers: a.headers ?? {} });
      }) as unknown as FetchLike;
      const client = dataForSeoClient({ fetch, sleep: async () => {} });
      try {
        const result = await dataForSeoEstimates(i.domain, { login: "me@acme.example", password: "s3cret", client });
        return { result, usage: client.usage(), sent };
      } catch (e) {
        return { error: (e as Error).message, refused: e instanceof SourceError ? e.refused : null, usage: client.usage(), sent };
      }
    },
  },
  // --- end native-intel-B
  "outreach.json": {
    fairOrder: (i: { due: { mailboxId: string; workspaceId: string; dueAt: number }[]; limit: number }) => fairOrder(i.due, i.limit).map((d) => d.mailboxId),
  },
  // --- native-intel-C
  "intent-watch.json": {
    filerKey: (s: string) => filerKey(s),
    usStateOf: (c: RegisterCompany) => usStateOf(c),
    parseSecSearch: (b: unknown) => orError(() => parseSecSearch(b)),
    pickFiler: (i: { company: RegisterCompany; hits: unknown }) => pickFiler(i.company, parseSecSearch(i.hits)),
    money: (n: number) => secMoney(n),
    secSearchUrl: (i: { name?: string; cik?: string; now: string }) => secSearchUrl(i.cik ? { cik: i.cik, forms: ["D", "S-1", "8-K"] } : { name: i.name, forms: ["D", "S-1", "8-K"] }, new Date(i.now), 180),
    parseFormDXml: (xml: string) => {
      const f = parseFormDXml(xml);
      return f && { industry: f.industry, amountSold: f.amountSold, offeringAmount: f.offeringAmount };
    },
    detectSecSignals: (i: { company: RegisterCompany; now: string; answers: [string, FakeAnswer][] }) =>
      recorded((fetch) => detectSecSignals(i.company, { userAgent: "climbOS test@example.com", fetch, now: () => new Date(i.now) }), i.answers),
    detectDirectorChanges: (i: { number: string; key: string; now: string; answer: FakeAnswer }) =>
      recorded((fetch) => detectDirectorChanges(i.number, { apiKey: i.key, fetch, now: () => new Date(i.now) }), [["", i.answer]]),
    detectNpiExpansion: (i: { company: RegisterCompany; knownCities: string[]; now: string; answer: FakeAnswer }) =>
      recorded((fetch) => detectNpiExpansion(i.company, i.knownCities, { fetch, now: () => new Date(i.now) }), [["", i.answer]]),
    readRegister: (i: { register: string; id: string; guid?: string; answers: [string, FakeAnswer][] }) =>
      recorded((fetch) => {
        const deps = { fetch, sleep: noSleep };
        if (i.register === "brreg") return brregRead(i.id, { client: brregClient(deps) });
        if (i.register === "recherche_entreprises") return rechercheRead(i.id, { client: rechercheClient(deps) });
        if (i.register === "prh") return prhRead(i.id, { client: prhClient(deps) });
        return abrRead(i.id, { guid: i.guid!, client: abrClient(deps) });
      }, i.answers),
    registerChanges: (i: { prev: RegisterReading | null; next: RegisterReading; opts: { source: string; register: string; registerId: string; at: string; brreg: boolean } }) =>
      registerChanges(i.prev, i.next, { ...i.opts, ...(i.opts.brreg ? { roleLabel: brregRole } : {}) }),
    officerHash: ([id, name]: [string, string]) => officerHash(id, name),
    parseSecConcept: (i: { body: unknown; metric: "revenue" | "net_income" | "total_assets"; cik: string }) => parseSecConcept(i.body, i.metric, i.cik),
    readSecFinancials: (i: { cik: string; ua: string; now: string; answers: [string, FakeAnswer][] }) =>
      recorded((fetch) => readSecFinancials(financialClient("sec_edgar", { fetch, sleep: noSleep }), i.cik, { userAgent: i.ua, now: Date.parse(i.now) }), i.answers),
    ixNumber: (i: { text: string; format: string | null; scale: string | null; sign: string | null }) => ixNumber(i.text, i),
    parseIxbrlAccounts: (i: { html: string; meta: Parameters<typeof parseIxbrlAccounts>[1] }) => parseIxbrlAccounts(i.html, i.meta),
    parseAccountsFilings: (b: unknown) => parseAccountsFilings(b),
    readChFinancials: (i: { number: string; key: string; known: string | null; answers: [string, FakeAnswer][] }) =>
      recorded((fetch) => readChFinancials(financialClient("companies_house", { fetch, sleep: noSleep }), i.number, { apiKey: i.key, knownTransaction: i.known }), i.answers),
    financialSignals: (i: { figures: ReportedFigure[]; now: string }) => financialSignals(i.figures, { now: Date.parse(i.now) }),
    applies: (i: { detector: Parameters<typeof applies>[0]; target: IntentTarget }) => applies(i.detector, i.target),
    backoffWeeks: (n: number) => backoffWeeks(n),
    mayBeUsCompany: (c: { country: string | null; domain: string | null }) => mayBeUsCompany(c),
    validSecUserAgent: (s: string) => validSecUserAgent(s),
    npiKindFor: (s: string) => npiKindFor(s) !== null,
    tidyName: (s: string) => tidyName(s),
    // intel2-B
    serperNews: (i: { query: string; now: string; answer: FakeAnswer }) => recorded((fetch) => serperNews("serper-key", { fetch: fetch as unknown as FetchLike, now: () => Date.parse(i.now) })(i.query), [["serper.dev", i.answer]]),
    braveNews: (i: { query: string; now: string; answer: FakeAnswer }) => recorded((fetch) => braveNews("brave-key", { fetch: fetch as unknown as FetchLike, now: () => Date.parse(i.now) })(i.query), [["brave.com", i.answer]]),
    parseDataForSeoNews: (task: Record<string, unknown>) => parseDataForSeoNews(task),
    dataForSeoPost: (i: { queries: string[]; answer: FakeAnswer }) => recorded(async (fetch) => [...(await dataForSeoPost("news", i.queries, dfsLogin, { fetch: fetch as unknown as FetchLike }))], [["task_post", i.answer]]),
    dataForSeoGet: (i: { id: string; answer: FakeAnswer }) => recorded((fetch) => dataForSeoGet("news", i.id, dfsLogin, { fetch: fetch as unknown as FetchLike }), [["task_get", i.answer]]),
    newsQueryName: (name: string) => newsQueryName(name),
    newsSignalsModel: (i: { articles: NewsArticle[]; company: RegisterCompany & { category?: string | null }; now: string; source: "gdelt" | "serper_news"; classes: Record<string, NewsClass | "hiring" | null> }) =>
      newsSignals(i.articles, i.company, { source: i.source, now: Date.parse(i.now), modelClasses: new Map(Object.entries(i.classes)) }),
    detectNews: (i: { company: RegisterCompany & { category?: string | null }; now: string; via: "serper" | "brave" | null; answers: [string, FakeAnswer][]; classes?: Record<string, NewsClass | "hiring" | null> }) =>
      recorded(async (fetch) => {
        const asked: string[][] = [];
        const f = fetch as unknown as FetchLike;
        const signals = await detectNews(i.company, {
          news: i.via ? newsSearchFor(i.via, "news-key", { fetch: f }) : null,
          fetch: f,
          sleep: noSleep,
          now: Date.parse(i.now),
          ...(i.classes ? { classifyTitles: async (titles: string[]) => (asked.push(titles), titles.map((t) => i.classes![t] ?? null)) } : {}),
        });
        return { signals, asked };
      }, i.answers),
    prefetchQueries: (targets: IntentTarget[]) => {
      // intent-watch.ts, before the news detector's loop.
      const byWs = new Map<string, string[]>();
      for (const t of targets) if (applies("news", t)) byWs.set(t.workspace_id, [...(byWs.get(t.workspace_id) ?? []), `"${newsQueryName(t.name)}"`]);
      return [...byWs];
    },
    queueBatch: async (i: { queries: string[]; cached: string[]; left: number }) => {
      const cache = memorySearchCache();
      for (const q of i.cached) await cache.set(searchCacheKey("news", q), { pending: "old", provider: "dataforseo", kind: "news", query: q }, 3600);
      const posted: string[] = [];
      const fetch = (async (url: string, init?: RequestInit) => {
        if (url.includes("task_post")) {
          const tasks = JSON.parse(String(init?.body)) as { keyword: string; tag: string }[];
          posted.push(...tasks.map((t) => t.keyword));
          return new Response(JSON.stringify({ status_code: 20000, tasks: tasks.map((t) => ({ id: `t${t.tag}`, status_code: 20100, data: { tag: t.tag } })) }), { status: 200 });
        }
        return new Response(JSON.stringify({ status_code: 20000, tasks: [{ status_code: 20000, result: [{ items: [] }] }] }), { status: 200 });
      }) as unknown as FetchLike;
      const s = createWebSearch({ keys: { dataforseo: dfsLogin }, cache, meter: { left: async () => i.left, record: async () => {} }, fetch, sleep: noSleep });
      const r = await s.prefetch("news", i.queries, { purpose: "news", waitMs: 60_000, pollMs: 0 });
      return { posted, ...r };
    },
    newsRoute: (i: { searchOn: boolean; left: number }) => (i.searchOn && i.left > 0 ? "search" : "gdelt"),
    // intel2-C
    parseCrtSh: (i: { body: string; domain: string }) => orError(() => parseCrtSh(i.body, i.domain)),
    subdomainMeaning: (i: { name: string; domain: string }[]) => i.map((x) => subdomainMeaning(x.name, x.domain)),
    crtShSignals: (i: { names: CertName[]; prev: CrtShState | null; domain: string; now: number }) => crtShSignals(i.names, i.prev, { domain: i.domain, now: i.now }),
    crtShState: (i: { names: CertName[]; prev: CrtShState | null; at: string }) => crtShState(i.names, i.prev, i.at),
    spfDomains: (txt: string[]) => spfDomains(txt),
    detectDnsTools: (i: { txt: string[]; mx: string[] }) => detectDnsTools(i),
    dnsHosts: (i: { domain: string; txt: string[]; mx: string[] }) => dnsHosts(i.domain, i),
    dnsToolSignals: (i: { prev: string[] | null; tools: DnsTool[]; records: number; at: string; domain: string }) => dnsToolSignals(i.prev, { tools: i.tools, records: i.records }, { at: i.at, domain: i.domain }),
    mergeDnsTech: (i: { tech: Tech[]; dns: DnsTool[] }) => mergeDnsTech(i.tech, i.dns),
    mergeGithubTech: (i: { tech: Tech[]; github: Tech[] }) => mergeGithubTech(i.tech, i.github),
    govNameKeys: (names: string[]) => names.map((n) => govNameKeys(n)),
    govNames: (cs: GovCompany[]) => cs.map((c) => govNames(c)),
    govCountry: (cs: (string | null)[]) => cs.map((c) => govCountry(c)),
    parseUsRecipients: (body: unknown) => parseUsRecipients(body),
    pickUsRecipient: (i: { recipients: UsRecipient[]; company: GovCompany }) => pickUsRecipient(i.recipients, i.company),
    parseUsAwards: (i: { body: unknown; uei: string; type: "contract" | "grant"; match: MatchQuality }) => parseUsAwards(i.body, i.uei, i.type, i.match),
    usAwardsQuery: (i: { uei: string; type: "contract" | "grant"; now: number }) => usAwardsQuery(i.uei, i.type, i.now),
    parseContractsFinder: (i: { body: unknown; company: GovCompany }) => parseContractsFinder(i.body, i.company),
    formatAmount: (xs: [number | null, "USD" | "GBP"][]) => xs.map(([a, c]) => govFormatAmount(a, c)),
    govSignals: (i: { awards: GovAward[]; prev: GovState | null; now: number }) => govSignals(i.awards, i.prev, { now: i.now }),
    govState: (i: { awards: GovAward[]; prev: GovState | null; us?: GovState["us"]; at: string }) => govState(i.awards, i.prev, i.us, i.at),
    onDomain: (xs: { url: string | null; domain: string }[]) => xs.map((x) => onDomain(x.url, x.domain)),
    parseDomainStories: (i: { body: Record<string, unknown>; domain: string }) => parseDomainStories(i.body, i.domain),
    launchName: (titles: string[]) => titles.map((t) => launchName(t)),
    parseNamedLaunches: (i: { body: Record<string, unknown>; names: string[] }) => parseNamedLaunches(i.body, i.names),
    parseHiringThreads: (body: Record<string, unknown>) => parseHiringThreads(body),
    parseHiringPosts: (i: { body: Record<string, unknown>; thread: { id: string; title: string }; names: string[]; domain: string }) => parseHiringPosts(i.body, i.thread, { names: i.names, domain: i.domain }),
    hackerNewsSignals: (i: { reading: HnReading; prev: HnState | null; now: number }) => hackerNewsSignals(i.reading, i.prev, { now: i.now }),
    hackerNewsState: (i: { reading: HnReading; prev: HnState | null; at: string }) => hackerNewsState(i.reading, i.prev, i.at),
    // intel2-F
    execRole: (titles: string[]) => titles.map((t) => f2ExecRole(t)),
    teamExecs: (i: { people: { name: string; role: string | null }[]; domain: string }) => f2TeamExecs(i.people, i.domain),
    teamChanges: (i: { prev: F2TeamState | null; now: F2TeamExec[]; at: string; url: string | null; peopleNow: number }) => f2TeamChanges(i.prev, i.now, { at: i.at, url: i.url, peopleNow: i.peopleNow }),
    feedLinksFromHtml: (i: { html: string; url: string }) => f2FeedLinksFromHtml(i.html, i.url),
    feedSignals: (i: { feeds: F2Feed[]; prev: { latest: string | null } | null; now: string }) => f2FeedSignals(i.feeds, i.prev, { now: Date.parse(i.now) }),
    feedState: (i: { feeds: F2Feed[]; at: string }) => f2FeedState(i.feeds, i.at),
    waybackDate: (xs: string[]) => xs.map(f2WaybackDate),
    cdxUrl: (i: { url: string; now: string }) => f2CdxUrl(i.url, Date.parse(i.now)),
    parseCdx: (body: string) => orError(() => f2ParseCdx(body)),
    summariseCaptures: (i: { kind: F2WatchedPage; url: string; caps: F2Capture[] }) => f2SummariseCaptures(i.kind, i.url, i.caps),
    contentText: (html: string) => f2ContentText(html),
    withoutSiteWide: (i: { page: F2PageText; home: F2PageText | null }) => f2WithoutSiteWide(i.page, i.home),
    waybackSignals: (i: { histories: F2PageHistory[]; now: string; team: { before: number; after: number; since: string } | null }) => f2WaybackSignals(i.histories, { now: Date.parse(i.now), team: i.team }),
    waybackState: (i: { histories: F2PageHistory[]; team: { before: number; after: number; since: string } | null; at: string }) => f2WaybackState(i.histories, i.team, i.at),
    readWayback: async (i: { pages: Record<F2WatchedPage, string | null>; teamPeopleNow: number | null; prev: Record<string, unknown> | null; now: string; answers: F2Answer[] }) => {
      const { fetch, requests } = f2Fetch(i.answers);
      try {
        return { out: await f2ReadWayback(i.pages, { fetch, now: () => Date.parse(i.now), teamPeopleNow: i.teamPeopleNow, prev: i.prev as never }), requests };
      } catch (e) {
        return { error: (e as Error).message, requests };
      }
    },
    readSitePages: async (i: { website: string; answers: F2Answer[]; check: string[] }) => {
      const { fetch, requests } = f2Fetch(i.answers);
      const sleeps: number[] = [];
      try {
        const { isAllowed, ...site } = await f2ReadSitePages(i.website, { fetch, sleep: async (ms) => void sleeps.push(ms) });
        return { site, allowed: i.check.map((u) => isAllowed!(u)), requests, sleeps };
      } catch (e) {
        return { error: (e as Error).message, requests, sleeps };
      }
    },
    runFeedsSource: async (i: { site: { domain: string; homeUrl: string | null; homeHtml: string | null; feeds: string[]; robotsKnown: boolean; disallowed: string[] }; prev: Record<string, unknown> | null; now: string; answers: F2Answer[] }) => {
      const { fetch, requests } = f2Fetch(i.answers);
      const origin = i.site.homeUrl ? new URL(i.site.homeUrl).origin : null;
      const site = {
        domain: i.site.domain,
        homeUrl: i.site.homeUrl,
        homeHtml: i.site.homeHtml,
        feeds: i.site.feeds,
        pages: {},
        ...(i.site.robotsKnown ? { isAllowed: (url: string) => !origin || !url.startsWith(origin) || !i.site.disallowed.some((p) => url === `${origin}${p}`) } : {}),
      };
      try {
        const r = await f2RunFeedsSource(site, i.prev ?? undefined, { fetch, now: () => Date.parse(i.now) });
        return { signals: r.signals, state: r.state, requests };
      } catch (e) {
        return { error: (e as Error).message, requests };
      }
    },
    // intel2-G
    githubCandidates: (links: string[]) => ghCandidates(links),
    parseAccount: (bodies: unknown[]) => bodies.map((b) => ghParseAccount(b)),
    parseRepos: (body: unknown) => ghParseRepos(body),
    contributorCount: (xs: { status: number; body: unknown; link: string | null }[]) => xs.map((a) => ghContributorCount(a)),
    accountIsCompany: (xs: { account: GitHubAccount; candidate: GitHubCandidate; company: { domain: string; name?: string | null } }[]) => xs.map((x) => ghAccountIsCompany(x.account, x.candidate, x.company)),
    topLanguages: (repos: GitHubRepo[]) => ghTopLanguages(repos),
    summariseRepos: (i: { account: GitHubAccount; repos: GitHubRepo[]; now: number }) => ghSummariseRepos(i.account, i.repos, i.now),
    githubSignals: (i: { reading: GitHubReading; prev: GitHubState | null; now: number }) => ghSignals(i.reading, i.prev, { now: i.now }),
    githubState: (i: { reading: GitHubReading | null; prev: GitHubState | null; at: string }) => ghState(i.reading, i.prev, i.at),
    githubTech: (r: GitHubReading) => ghTech(r),
    // GitHub's API answered from the fixture (by exact address); no cache, so the hour's limit isn't remembered.
    readGitHub: async (i: { links: string[]; company: { domain: string; name: string | null }; now: number; answers: [string, number, Record<string, string>, string][] }) => {
      const requests: string[] = [];
      const fetch = (async (url: string) => {
        requests.push(String(url));
        const a = i.answers.find(([u]) => u === String(url));
        return new Response(a ? a[3] : "", { status: a ? a[1] : 404, headers: a ? a[2] : {} });
      }) as unknown as FetchLike;
      try {
        return { out: await ghRead(i.links, i.company, { fetch, now: () => i.now }), requests };
      } catch (e) {
        return { error: (e as Error).message, requests };
      }
    },
    detectCertifications: (i: { text: string; url: string }) => cpDetectCertifications(i.text, i.url),
    isSecurityTxt: (xs: { body: string; contentType: string | null }[]) => xs.map((x) => cpIsSecurityTxt(x.body, x.contentType ?? undefined)),
    competitorMentions: (i: { text: string; links: { href: string }[]; competitors: { domain: string; name: string }[]; own: string }) => cpCompetitorMentions(i.text, i.links, i.competitors, i.own),
    complianceSignals: (i: { reading: ComplianceReading; prev: ComplianceState | null; at: string }) => cpComplianceSignals(i.reading, i.prev, { at: i.at }),
    competitorToolSignals: (i: { tools: { name: string; vendor?: string | null }[]; competitors: { domain: string; name: string }[]; at: string }) => cpCompetitorToolSignals(i.tools, i.competitors, { at: i.at }),
    // The site answered from the fixture (by exact address, with a content type); the waits recorded.
    readCompliance: async (i: { website: string; competitors: { domain: string; name: string }[]; answers: [string, number, string, string][] }) => {
      const requests: string[] = [];
      const sleeps: number[] = [];
      const fetch = (async (url: string) => {
        requests.push(String(url));
        const a = i.answers.find(([u]) => u === String(url));
        return new Response(a ? a[3] : "", { status: a ? a[1] : 404, headers: { "content-type": a ? a[2] : "text/plain" } });
      }) as unknown as FetchLike;
      try {
        return { out: await cpReadCompliance(i.website, i.competitors, { fetch, sleep: async (ms) => void sleeps.push(ms) }), requests, sleeps };
      } catch (e) {
        return { error: (e as Error).message, requests, sleeps };
      }
    },
  },
  // --- end native-intel-C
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
  // --- native-intel
  "intel-engine.json": {
    intentTerms: (i: { keywords: string[]; offerings: string | null }) => intentTerms(i),
    termMatches: (i: { keywords: string[]; text: string }) => intentTerms({ keywords: i.keywords }).map((t) => termMatches(t, i.text)),
    cleanWeights: (raw: unknown) => cleanWeights(raw),
    cleanProfiles: (raw: unknown) => cleanProfiles(raw),
    cleanBands: (raw: unknown) => cleanBands(raw),
    cleanScoreWeights: (raw: unknown) => cleanScoreWeights(raw),
    signalFreshness: (i: { at: string | null; now: string; kind: string; profiles: unknown; freshUntil: string | null }) => signalFreshness(i.at, new Date(i.now), profileFor(i.kind, cleanProfiles(i.profiles)), i.freshUntil),
    trendOf: (i: { history: { day: string; intent: number | null }[]; current: number | null; now: string }) => trendOf(i.history, i.current, new Date(i.now)),
    learnWeights: (i: { deals: { companyId: string; won: boolean; closedAt: string }[]; signals: { companyId: string; kind: string; at: string }[]; now: string }) => learnWeights(i.deals, i.signals, new Date(i.now)),
    matchTopicRules: (i: { topics: Topic[]; signals: { text: string; kind: string }[] }) => i.signals.map((s) => matchTopicRules(s.text, i.topics, s.kind)),
    titleFits: (i: { pairs: [string, string][] }) => i.pairs.map(([b, r]) => titleFits(b, r)),
    offerRelevance: (i: { offers: Offer[]; topics: Topic[]; evidence: { kind: string; text: string; topicId: string | null }[] }) => {
      const byId = new Map(i.topics.map((t) => [t.id, t]));
      return i.evidence.map((e) => i.offers.map((o) => offerRelevance(o, { id: "x", ...e }, byId)));
    },
    pickDecisionMaker: (i: { contacts: Parameters<typeof pickDecisionMaker>[0]; offer: Offer | null }) => pickDecisionMaker(i.contacts, i.offer),
    standardIndustry: (xs: string[]) => xs.map((x) => standardIndustry(x)?.name ?? null),
    profileTargets: (i: TargetsInput) => {
      const t = profileTargets(i);
      const { exclusions, ...score } = t.score;
      return {
        places: t.places, sizes: t.sizes, buyerTitles: t.buyerTitles, pains: t.pains, keywords: t.keywords, triggers: t.triggers, competitors: t.competitors, offers: t.offers,
        terms: t.terms, requireBuyerFit: t.requireBuyerFit,
        score: { ...score, exclusions: exclusions ? { ...exclusions, industries: exclusions.industries.map((x) => ({ raw: x.raw, std: x.std })) } : null },
      };
    },
    scoreStoredCompany: (i: { targets: TargetsInput; companies: (Parameters<typeof scoreStoredCompany>[0] & { lookalike_row: unknown })[] }) => {
      const profile = profileTargets(i.targets).score;
      return i.companies.map((c) => scoreStoredCompany({ ...c, lookalike: readLookalike(c.lookalike_row) }, profile));
    },
    signalRelevance: (i: { targets: TargetsInput; topics: Topic[]; signals: { kind: string; text: string; topicId: string | null }[] }) => {
      const t = profileTargets(i.targets);
      const byId = new Map(i.topics.map((x) => [x.id, x]));
      return i.signals.map((s) => signalRelevance(t, { id: "s", ...s }, byId));
    },
    buyerFit: (i: { targets: TargetsInput; companies: Parameters<typeof buyerFitForOpportunities>[1][] }) => {
      const t = profileTargets(i.targets);
      return i.companies.map((c) => buyerFitForOpportunities(t, c));
    },
    scoreCompany: (i: { fit: LeadScore | null; evidence: Evidence[]; history: { day: string; intent: number | null; signal?: number | null }[]; hasOffers: boolean; settings: Record<string, unknown>; now: string }) =>
      scoreCompany(
        { fit: i.fit, evidence: i.evidence, history: i.history, hasOffers: i.hasOffers },
        {
          weights: cleanScoreWeights(i.settings.score_weights),
          profiles: cleanProfiles(i.settings.decay_profiles),
          bands: cleanBands(i.settings.bands),
          manual: cleanWeights(i.settings.weights),
          learned: cleanWeights((i.settings.learned as { weights?: unknown } | undefined)?.weights),
        },
        new Date(i.now),
      ),
    buildCandidates: (i: { company: Parameters<typeof buildCandidates>[0]["company"]; evidence: OppEvidence[]; offers: Offer[]; topics: Topic[]; contacts: Parameters<typeof buildCandidates>[0]["contacts"]; now: string }) =>
      buildCandidates({ company: i.company, evidence: i.evidence, offers: i.offers, topicsById: new Map(i.topics.map((t) => [t.id, t])), contacts: i.contacts }, new Date(i.now)),
    candidateScore: ([o, m]: [number | null, number]) => candidateScore(o, m),
    problemKey: ([o, p]: [string | null, string]) => problemKey(o, p),
    keepCited: (i: { statements: ({ text: string; evidence_ids: string[] } | null)[]; known: string[] }) => keepCited(i.statements, new Set(i.known)),
    parseDetails: (raw: unknown) => parseDetails(raw),
    checkProblems: (i: { answer: unknown; input: Parameters<typeof suggestProblems>[1] }) =>
      suggestProblems({ has: { llm: true }, generateJson: async () => i.answer } as unknown as Parameters<typeof suggestProblems>[0], i.input),
    checkExplanation: (i: { raw: ExplainRaw; input: ExplainInput }) => checkExplanation(i.raw, i.input),
    profileMatchText: (p: CompanyProfile | null) => profileMatchText(p),
  },
  // --- end native-intel
  // --- native-topics
  "topics.json": {
    companyTopicText: (i: TopicSource) => companyTopicText(i),
    topicTextHash: (t: string) => topicTextHash(t),
    topicTokens: (t: string) => topicTokens(t),
    textLanguage: (t: string) => textLanguage(t),
    centreMeans: (i: { rows: number[][]; groups: string[]; dims: number }) => {
      const m = centreMeans(Int8Array.from(i.rows.flat()), i.dims, i.groups);
      const r = (a: Float32Array) => Array.from(a, (x) => Math.round(x * 1e5) / 1e5);
      return { all: r(m.all), by: Object.fromEntries(Object.entries(m.by).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, r(v)])) };
    },
    knnExact: (i: { rows: number[][]; dims: number; k: number }) => {
      const r = knnExact(Int8Array.from(i.rows.flat()), i.dims, i.k);
      return { idx: Array.from(r.idx), score: Array.from(r.score) };
    },
    clusterVectors: (i: { rows: number[][]; dims: number; k: number; minClusterSize: number; groups: string[] }) => {
      const data = Int8Array.from(i.rows.flat());
      const c = centreBy(data, i.dims, i.groups, centreMeans(data, i.dims, i.groups));
      const r = clusterVectors(c, i.dims, knnExact(c, i.dims, i.k), { minClusterSize: i.minClusterSize });
      return { labels: Array.from(r.labels), clusters: r.clusters };
    },
    describeGroups: (i: { rows: number[][]; dims: number; k: number; minClusterSize: number; groups: string[] }) => {
      const data = Int8Array.from(i.rows.flat());
      const c = centreBy(data, i.dims, i.groups, centreMeans(data, i.dims, i.groups));
      const { labels, clusters } = clusterVectors(c, i.dims, knnExact(c, i.dims, i.k), { minClusterSize: i.minClusterSize });
      const r = describeGroups(c, i.dims, labels, clusters);
      return { groups: r.groups.map((g) => ({ members: g.members, centroid: Array.from(g.centroid), radius: g.radius, typical: g.typical })), fit: Array.from(r.fit) };
    },
    termCounter: (i: { companies: [number, string[]][]; groups: number }) => {
      const t = new TermCounter(i.groups);
      for (const [g, tokens] of i.companies) t.add(g, tokens);
      return t.terms();
    },
    labelFromTerms: (t: string[]) => labelFromTerms(t),
    checkGroupLabel: (i: { label: unknown; terms: string[] }) => checkGroupLabel(i.label, i.terms),
    keepGroupIds: (i: { old: { id: string; members: string[] }[]; fresh: string[][] }) => keepGroupIds(i.old.map((o) => ({ id: o.id, members: new Set(o.members) })), i.fresh),
    nearestGroup: (i: { v: number[]; groups: { centroid: number[]; radius: number }[] }) =>
      nearestGroup(Int8Array.from(i.v), i.groups.map((g) => ({ centroid: Int8Array.from(g.centroid), radius: g.radius }))),
    linkGroupToTopic: (i: { terms: string[]; centroid: number[] | null; topics: IntelTopic[]; topicVectors: { id: string; vector: number[] }[] }) => linkGroupToTopic(i.terms, i.centroid, i.topics, i.topicVectors),
    lookalikes: (i: { ids: string[]; rows: number[][]; dims: number; seeds: string[] }) =>
      [...lookalikes({ ids: i.ids, data: Int8Array.from(i.rows.flat()), dims: i.dims }, i.seeds)].map(([id, l]) => ({ id, ...l })),
    groupLabelPrompt: (i: { terms: string[]; examples: string[] }) => groupLabelPrompt(i.terms, i.examples),
    minClusterSizeFor: (xs: number[]) => xs.map(minClusterSizeFor),
  },
  "profiles.json": {
    hashOf: (s: string) => hashOf(s),
    rerankPlan: (i: { hashes: { fit: string; relevance: string; opportunities: string; terms: string }; stored: Record<string, string> | null }) => rerankPlan({ hashes: i.hashes }, i.stored),
    rerankPercent: (i: { plan: RerankStage[]; stage: RerankStage; share: number }) => rerankPercent(i.plan, i.stage, i.share),
  },
  // --- end native-topics
  // --- native-enrich
  "page-text.json": {
    pageText: (html: string) => pageText(html),
    joinedText: (i: { html: string; max: number | null }) => (i.max === null ? joinedText(pageText(i.html)) : joinedText(pageText(i.html), i.max)),
  },
  // --- native-enrich-sources
  "phones.json": {
    checkPhone: (i: { raw: string; region: string | null }) => checkPhone(i.raw, i.region),
    checkPhones: (i: { raws: string[]; region: string | null }) => {
      const check = checkPhones(i.raws, i.region);
      return { check, text: describePhoneCheck(check) };
    },
    phoneRegion: (i: { country: string | null; domain: string | null }) => phoneRegion(i.country, i.domain) ?? null,
  },
  "enrich-sources.json": {
    dnsRules: () => DNS_RULES,
    detectDnsTools: (i: { txt: string[]; mx: string[] }) => detectDnsTools(i),
    spfDomains: (t: string[]) => spfDomains(t),
    dnsHosts: (i: { domain: string; txt: string[]; mx: string[] }) => dnsHosts(i.domain, i),
    dnsToolSignals: (i: { prev: string[] | null; tools: never[]; records: number; at: string; domain: string }) => dnsToolSignals(i.prev, { tools: i.tools, records: i.records }, { at: i.at, domain: i.domain }),
    describeDnsTools: (t: never[]) => describeDnsTools(t),
    parseCrtSh: (i: { body: string; domain: string }) => {
      try {
        return parseCrtSh(i.body, i.domain);
      } catch (e) {
        return { error: (e as Error).message };
      }
    },
    subdomainMeaning: (i: { name: string; domain: string }) => subdomainMeaning(i.name, i.domain),
    crtShSignals: (i: { names: never[]; prev: never; domain: string; now: number }) => crtShSignals(i.names, i.prev, { domain: i.domain, now: i.now }),
    crtShState: (i: { names: never[]; prev: never; at: string }) => crtShState(i.names, i.prev, i.at),
    describeCrtSh: (i: { names: never[]; fresh: number }) => describeCrtSh(i.names, i.fresh),
    waybackDate: (s: string) => waybackDate(s),
    cdxUrl: (i: { url: string; now: number }) => cdxUrl(i.url, i.now),
    parseCdx: (b: string) => parseCdx(b),
    summariseCaptures: (i: { kind: never; url: string; caps: never[] }) => summariseCaptures(i.kind, i.url, i.caps),
    waybackSignals: (i: { histories: never[]; now: number; team: never }) => waybackSignals(i.histories, { now: i.now, team: i.team }),
    describeHistories: (h: never[]) => describeHistories(h),
    waybackState: (i: { histories: never[]; team: never; at: string }) => waybackState(i.histories, i.team, i.at),
    contentText: (h: string) => contentText(h),
    withoutSiteWide: (i: { page: never; home: never }) => withoutSiteWide(i.page, i.home),
    govNameKeys: (s: string) => govNameKeys(s),
    sameCompanyName: (i: { names: string[]; candidate: string }) => govSameCompanyName(i.names, i.candidate),
    govCountry: (s: string | null) => govCountry(s),
    govNames: (c: never) => govNames(c),
    parseUsRecipients: (b: unknown) => parseUsRecipients(b),
    pickUsRecipient: (i: { recipients: never[]; c: never }) => pickUsRecipient(i.recipients, i.c),
    parseUsAwards: (i: { body: unknown; uei: string; type: never; match: never }) => parseUsAwards(i.body, i.uei, i.type, i.match),
    usAwardsQuery: (i: { uei: string; type: never; now: number }) => usAwardsQuery(i.uei, i.type, i.now),
    parseContractsFinder: (i: { body: unknown; c: never }) => parseContractsFinder(i.body, i.c),
    formatAmount: (i: { amount: number | null; currency: never }) => formatAmount(i.amount, i.currency),
    govSignals: (i: { awards: never[]; prev: never; now: number }) => govSignals(i.awards, i.prev, { now: i.now }),
    govState: (i: { awards: never[]; prev: never; us: never; at: string }) => govState(i.awards, i.prev, i.us, i.at),
    describeGov: (i: { awards: never[]; checked: string[]; us: never }) => describeGov(i.awards, i.checked, i.us),
    githubCandidates: (l: string[]) => githubCandidates(l),
    parseAccount: (b: unknown) => parseAccount(b),
    parseRepos: (b: unknown) => parseRepos(b),
    contributorCount: (a: never) => contributorCount(a),
    accountIsCompany: (i: { account: never; candidate: never; company: never }) => accountIsCompany(i.account, i.candidate, i.company),
    topLanguages: (r: never[]) => topLanguages(r),
    summariseRepos: (i: { account: never; repos: never[]; now: number }) => summariseRepos(i.account, i.repos, i.now),
    githubSignals: (i: { r: never; prev: never; now: number }) => githubSignals(i.r, i.prev, { now: i.now }),
    githubState: (i: { r: never; prev: never; at: string }) => githubState(i.r, i.prev, i.at),
    describeGitHub: (i: { r: never; linked: boolean }) => describeGitHub(i.r, i.linked),
    parseDomainStories: (i: { body: never; domain: string }) => parseDomainStories(i.body, i.domain),
    launchName: (t: string) => launchName(t),
    parseNamedLaunches: (i: { body: never; names: string[] }) => parseNamedLaunches(i.body, i.names),
    parseHiringThreads: (b: never) => parseHiringThreads(b),
    parseHiringPosts: (i: { body: never; thread: never; company: never }) => parseHiringPosts(i.body, i.thread, i.company),
    hackerNewsSignals: (i: { r: never; prev: never; now: number }) => hackerNewsSignals(i.r, i.prev, { now: i.now }),
    hackerNewsState: (i: { r: never; prev: never; at: string }) => hackerNewsState(i.r, i.prev, i.at),
    describeHackerNews: (r: never) => describeHackerNews(r),
    feedLinksFromHtml: (i: { html: string; url: string }) => feedLinksFromHtml(i.html, i.url),
    feedSignals: (i: { feeds: never[]; prev: never; now: number }) => feedSignals(i.feeds, i.prev, { now: i.now }),
    feedState: (i: { feeds: never[]; at: string }) => feedState(i.feeds, i.at),
    describeFeeds: (f: never[]) => describeFeeds(f),
    siteInfoFromFacts: (i: { facts: never; domain: string; company: never }) => siteInfoFromFacts(i.facts, i.domain, i.company ?? undefined),
    applies: (i: { id: never; site: never }) => sourceApplies(i.id, i.site),
  },
  "enrich-registry.json": {
    employeeRange: (n: number) => employeeRange(n),
    mergeFacts: (parts: never[]) => mergeFacts(...parts),
    nameSimilarity: (i: [string, string]) => nameSimilarity(i[0], i[1]),
    pickRegisterMatch: (i: { company: never; candidates: never[] }) => {
      const m = pickRegisterMatch(i.company, i.candidates);
      return m ? { id: (m.candidate as { id: string }).id, confidence: m.confidence, basis: m.basis } : null;
    },
    registerCountry: (i: { c: never; hint: string | null }) => registerCountry(i.c, i.hint),
    countryCode: (s: string | null) => countryCode(s),
    gleifCountry: (i: { c: never; hint: string | null }) => gleifCountry(i.c, i.hint),
    websiteVariants: (s: string) => websiteVariants(s),
    wikidataQuery: (s: string) => wikidataQuery(s),
    parseWikidata: (i: { body: unknown; name: string | null; at: string }) => parseWikidata(i.body, i.name, i.at),
    isUkCompany: (c: never) => isUkCompany(c),
    pickCompaniesHouseMatch: (i: { company: never; items: never[] }) => pickCompaniesHouseMatch(i.company, i.items),
    sicDescription: (s: string) => sicDescription(s),
    officerDisplayName: (s: string) => officerDisplayName(s),
    parseDirectors: (i: { body: unknown; number: string; max: number }) => parseDirectors(i.body, i.number, i.max),
    parseCompaniesHouseProfile: (i: { body: unknown; at: string; confidence: number }) => parseCompaniesHouseProfile(i.body, i.at, i.confidence),
    parseTickers: (b: unknown) => parseTickers(b),
    matchTicker: (i: { name: string; tickers: never[] }) => matchTicker(i.name, i.tickers),
    parseSubmissions: (i: { body: unknown; domain: string | null; at: string }) => parseSubmissions(i.body, i.domain, i.at),
    pickGleifMatch: (i: { company: never; country: string; records: never[] }) => pickGleifMatch(i.company, i.country, i.records),
    formatGleifAddress: (a: never) => formatGleifAddress(a),
    parseGleifRecord: (i: { match: never; at: string; parents: never; legalFormName: string | null }) => parseGleifRecord(i.match, i.at, { parents: i.parents, legalFormName: i.legalFormName }),
    gleifSearchPath: (i: { name: string; country: string }) => gleifSearchPath(i.name, i.country),
    brregCandidates: (b: unknown) => brregCandidates(b).map(({ unit: _u, ...c }) => c),
    parseBrregUnit: (i: { u: never; at: string; confidence: number }) => parseBrregUnit(i.u, i.at, i.confidence),
    rechercheCandidates: (b: unknown) => rechercheCandidates(b).map(({ result: _r, ...c }) => c),
    parseRecherche: (i: { r: never; at: string; confidence: number }) => parseRecherche(i.r, i.at, i.confidence),
    prhCandidates: (b: unknown) => prhCandidates(b).map(({ company: _c, ...c }) => c),
    parsePrh: (i: { c: never; at: string; confidence: number }) => parsePrh(i.c, i.at, i.confidence),
    abrCandidates: (b: unknown) => abrCandidates(b),
    parseAbrDetails: (i: { d: never; at: string; confidence: number }) => parseAbrDetails(i.d, i.at, i.confidence),
  },
  "enrich-web.json": {
    parseGreenhouse: (i: { jobs: unknown; depts: unknown }) => parseGreenhouse(i.jobs, i.depts ?? undefined),
    parseLever: (b: unknown) => parseLever(b),
    parseAshby: (b: unknown) => parseAshby(b),
    parseWorkable: (b: unknown) => parseWorkable(b),
    parseSmartRecruiters: (b: unknown) => parseSmartRecruiters(b),
    parseRecruitee: (b: unknown) => parseRecruitee(b),
    parsePersonioXml: (x: string) => parsePersonioXml(x),
    // Teamtailor writes text even when null; the Rust Job leaves a missing text out.
    parseTeamtailorRss: (x: string) => parseTeamtailorRss(x).map((j) => (j.text === null ? (({ text: _t, ...rest }) => rest)(j) : j)),
    parseWorkday: (b: unknown) => parseWorkday(b),
    parseBambooHr: (b: unknown) => parseBambooHr(b),
    parseBreezy: (b: unknown) => parseBreezy(b),
    parsePinpoint: (b: unknown) => parsePinpoint(b),
    feedUrl: (b: never) => feedUrl(b),
    // decodeEntities is private: plainText runs it twice around stripping tags, which these inputs survive.
    decodeEntities: (s: string) => hiringPlainText(s, 1500),
    parseCollinfo: (b: string) => parseCollinfo(b),
    cdxQueryUrl: (i: { cdxApi: string; domain: string }) => cdxQueryUrl({ id: "x", name: "x", cdxApi: i.cdxApi, from: null, to: null }, i.domain),
    parseCdxLines: (b: string) => parseCdxLines(b),
    pageKey: (u: string) => pageKey(u),
    ccDate: (t: string) => ccDate(t),
    describeArchive: (a: never) => describeArchive(a),
    nameFromDomain: (d: string) => nameFromDomain(d),
    companyNameFromTitle: (i: { title: string; domain: string; place: string | null }) => companyNameFromTitle(i.title, i.domain, i.place === null ? {} : { place: i.place }),
    domainFromUrl: (u: string | null) => domainFromUrl(u),
    websiteFromValue: (v: string | null) => websiteFromValue(v),
    wikidataWebsiteQuery: (q: never) => wikidataWebsiteQuery(q),
    domainFromEmails: (e: (string | null)[]) => domainFromEmails(e),
  },
  // --- end native-enrich-sources
  // --- native-enrich-profiles
  "company-profile.json": {
    pageBasics: (i: { html: string; url: string }) => {
      const f = extractPage(i.html, i.url, null);
      return { title: f.title, description: f.description, links: f.links, address: f.address };
    },
    profilePage: (i: { url: string; html: string; kind: ProfilePage["kind"] }) => profilePage(i.url, i.html, i.kind),
    linkKind: (i: { href: string; text: string }) => linkKind(i),
    pickProfileLinks: (i: { links: { href: string; text: string }[]; home: string; max: number }) => pickProfileLinks(i.links, new URL(i.home), i.max),
    looseText: (s: string) => looseText(s),
    snippet: (i: { line: string; start: number; end: number | null }) => (i.end === null ? snippet(i.line, i.start) : snippet(i.line, i.start, i.end)),
    findQuote: (i: { lines: string[]; quote: string }) => findQuote(i.lines, i.quote),
    ruleProfile: () => ruleProfile(cpPages()).fields,
    mergeProfileFields: (i: { qwen: Partial<Record<string, CompanyProfileField>> }) => mergeProfileFields({ rules: ruleProfile(cpPages()).fields, qwen: i.qwen }, PROFILE_GATE),
    qwenText: (i: { max: number }) => qwenText(cpPages(), i.max),
    parseQwenProfile: (i: { raw: unknown; model: string }) => parseQwenProfile(i.raw, cpPages(), i.model),
    grounded: (i: { summary: string }) => grounded(i.summary, cpPages()),
    summaryShape: (i: { text: string }) => summaryShape(i.text, cpPages()),
    profileFresh: (i: { p: { version?: string; at?: string } | null; now: string }) => profileFresh(i.p, new Date(i.now)),
    isHtml: (i: { headers: Record<string, string>; body: string }) => isHtml(i.headers, i.body),
    looksLikeBotWall: (i: { status: number; html: string }) => looksLikeBotWall(i.status, i.html),
  },
  "profile-suggest.json": {
    sourceFromHtml: (i: { url: string; html: string }) => sourceFromHtml(i.url, i.html),
    rulesSuggest: (i: { html: [string, string][]; pasted: string }) => rulesSuggest(spPages(i)),
    suggestionPrompt: (i: { html: [string, string][]; pasted: string; max: number }) => suggestionPrompt(spPages(i), i.max),
    parseModelSuggestions: (i: { html: [string, string][]; pasted: string; raw: unknown; method: "cloud" | "qwen" }) => parseModelSuggestions(i.raw, spPages(i), i.method),
    sentenceAround: (i: { text: string; at: number }) => sentenceAroundForParity(i.text, i.at),
    snippetIn: (i: { snippet: string; url: string | null; pages: [string, string][] }) =>
      snippetIn(i.snippet, i.pages.map(([url, text]) => ({ url, text })), i.url ?? undefined)?.url ?? null,
    cleanField: (i: { field: BusinessProfileField; value: unknown }) => cleanField(i.field, i.value ?? undefined),
    cleanProfile: (v: unknown) => cleanProfile(v),
    alreadyInProfile: (i: { profile: unknown; s: Pick<ProfileSuggestion, "field" | "value"> }) => alreadyInProfile(cleanProfile(i.profile), i.s),
    dedupe: (list: ProfileSuggestion[]) => dedupeSuggestions(list),
  },
  // --- end native-enrich-profiles
  // --- native-enrich-leadsearch
  "lead-search.json": {
    categoryKey: (c: string) => categoryKey(c),
    tagsForCategory: (c: string) => tagsForCategory(c),
    isOnlineOnlyCategory: (c: string) => isOnlineOnlyCategory(c),
    buildOverpassQuery: (i: { category: string; boxes: [number, number, number, number][]; limit: number }) => buildOverpassQuery(i.category, i.boxes, i.limit),
    resolveSearchArea: async (i: { category: string; place: string; first: unknown; cities: unknown[] }) => {
      try {
        // Each case its own Nominatim host, so the one-request-a-second gap doesn't add up.
        const host = `https://n${i.place.toLowerCase().replace(/[^a-z0-9]+/g, "")}.nominatim.test`;
        return await resolveSearchArea({ category: i.category, place: i.place }, { fetch: leadFetch(i.first, i.cities), nominatimUrl: host });
      } catch (e) {
        return { error: (e as Error).message };
      }
    },
    searchOpenStreetMap: (i: { category: string; area: SearchArea; limit: number; elements: unknown[] }) => searchOpenStreetMap(i.category, i.area, i.limit, { fetch: leadFetch(null, i.elements) }),
    boxIndex: (i: { boxes: [number, number, number, number][]; lat: number | null; lon: number | null }) => boxIndex(i.boxes, i.lat, i.lon),
    centreOf: (i: { box: [number, number, number, number]; span: number }) => centreOf(i.box, i.span),
    leadSearchCacheKey: (i: { category: string; place: string }) => leadSearchCacheKey(i.category, i.place),
    mergeCompanies: (i: { lists: Company[][]; boxes: [number, number, number, number][]; limit: number; areas: string[] | null }) => mergeCompanies(i.lists, i.boxes, i.limit, i.areas ?? undefined),
    normaliseName: (s: string) => normaliseName(s),
    sameBusiness: ([a, b]: [Company, Company]) => sameBusiness(a, b),
    phoneKey: (s: string | null) => phoneKey(s),
    streetKey: (s: string | null) => streetKey(s),
    flagProspects: (cs: Company[]) => flagProspects(cs),
    flagFromOsmTags: (i: { tags: Record<string, string>; name: string; domain: string | null }) => flagFromOsmTags(i.tags, i.name, i.domain),
    flagFromOverture: (i: { row: { brand?: string | null; brand_wikidata?: string | null; category: string | null }; name: string; domain: string | null }) => flagFromOverture({ ...i.row, category: i.row.category ?? null }, i.name, i.domain),
    publicRecords: (s: string) => ({ tidyName: tidyName(s), entityLike: entityLike(s) }),
    businessName: ([t, l]: [string | null, string | null]) => businessName(t, l),
    usPhone: (s: string | null) => usPhone(s),
    zip5: (s: string | null) => zip5(s),
    residentialAddress: (s: string | null) => residentialAddress(s),
    usLocalities: (a: SearchArea) => usLocalities(a),
    npiKindFor: (c: string) => npiKindFor(c)?.terms ?? null,
    npiApplies: (i: { category: string; area: SearchArea }) => npiApplies(i.category, i.area),
    buildNpiRequests: (i: { category: string; area: SearchArea; max: number }) => buildNpiRequests(i.category, i.area, i.max),
    parseNpiResponse: (i: { body: string; category: string }) => leadErr(() => parseNpiResponse(i.body, npiKindFor(i.category)?.primary)),
    licenceKindKey: (c: string) => licenceKindKey(c),
    licenceMatchFor: (i: { city: string; category: string }) => licenceMatchFor(leadCity(i.city), i.category),
    licenceTargets: (i: { category: string; area: SearchArea }) => licenceTargets(i.category, i.area).map((c) => c.id),
    buildLicenceQuery: (i: { city: string; category: string; limit: number; today: string; token: string | null }) => buildLicenceQuery(leadCity(i.city), i.category, i.limit, i.today, i.token ?? undefined),
    parseLicenceResponse: (i: { city: string; body: string; category: string }) => leadErr(() => parseLicenceResponse(leadCity(i.city), i.body, i.category)),
    overtureMatchFor: (c: string) => overtureMatchFor(c),
    filesForBox: (i: { files: { url: string; bbox: [number, number, number, number] }[]; box: [number, number, number, number] }) => filesForBox(i.files, i.box),
    buildOvertureQuery: (i: { files: string[]; box: [number, number, number, number]; match: OvertureMatch; limit: number }) => buildOvertureQuery(i.files, i.box, i.match, i.limit),
    overtureRowToCompany: (r: OvertureRow) => overtureRowToCompany(r),
  },
  // --- end native-enrich-leadsearch
  // --- end native-enrich
  // --- native-enrich-core
  "enrich-people.json": {
    classifyEmail: (a: string) => classifyEmail(a),
    normaliseNamePart: (a: string) => normaliseNamePart(a),
    shapesFor: (a: string) => shapesFor(a),
    splitName: (a: string) => splitName(a),
    seniorityOf: (a: string | null) => seniorityOf(a),
    hostOf: (a: string) => hostOf(a),
    patternsMatching: (i: { first: string; last: string | null; email: string }) => patternsMatching({ first: i.first, last: i.last }, i.email),
    inferEmailPattern: (i: { pairs: { name: string; email: string }[]; domain: string; loose: string[] }) => inferEmailPattern(i.pairs, i.domain, i.loose),
    candidateEmails: (i: { first: string; last: string | null; domain: string; inferred: never; max: number }) => candidateEmails({ first: i.first, last: i.last }, i.domain, i.inferred, i.max),
    nameFromAddress: (a: string) => nameFromAddress(a),
    matchEmailToPerson: (i: { people: string[]; emails: string[] }) => [...matchEmailToPerson(i.people.map((name) => ({ name })), i.emails).entries()],
    cleanEmail: (a: string) => cleanEmail(a),
    deobfuscate: (a: string) => deobfuscate(a),
    normalisePhone: (i: { raw: string; country: string | null }) => normalisePhone(i.raw, i.country),
    socialFromUrl: (a: string) => socialFromUrl(a),
    looksLikeName: (a: string) => looksLikeName(a),
    fold: (a: string) => fold(a),
    pickProfile: (i: { results: never; first: string; last: string | null; name: string | null; domain: string | null }) => pickProfile(i.results, { first: i.first, last: i.last }, { name: i.name, domain: i.domain }),
    parseReacherKey: (a: string | null) => parseReacherKey(a),
    hunterStatus: (a: string | null) => hunterStatus(a),
    providerStatus: (i: { status: string | null; result: string | null }) => providerStatus(i.status, i.result),
    betterContactCacheKey: (i: never) => betterContactCacheKey(i),
    describeArchive: (a: never) => describeArchive(a),
    mergeDnsTech: (i: { tech: never; dns: never }) => mergeDnsTech(i.tech, i.dns),
  },
  "enrich-website.json": {
    extractPage: (i: { html: string; url: string; country: string | null }) => extractPage(i.html, i.url, i.country),
    detectTech: (i: { html: string; headers: Record<string, string> }) => detectTech(i.html, i.headers),
    feedLinksFromHtml: (i: { html: string; url: string }) => feedLinksFromHtml(i.html, i.url),
    isHtml: (i: { headers: Record<string, string>; body: string }) => isHtml(i.headers, i.body),
    looksLikeBotWall: (i: { status: number; html: string }) => looksLikeBotWall(i.status, i.html),
  },
  "enrich-persist.json": {
    planEnrichmentWrite: (i: { company: never; outcome: never; existing: never; at: string }) =>
      planEnrichmentWrite({ company: i.company, outcome: i.outcome, existingContacts: i.existing, profile: { categories: [], locations: [], tech: [] }, at: i.at }),
    enrichmentSentence: (s: never) => enrichmentSentence(s),
    mergeFacts: (parts: never[]) => mergeFacts(...parts),
    siteTopicText: (f: never) => siteTopicText(f),
  },
  // --- end native-enrich-core
  // --- native-enrich-stack
  "stack.json": {
    detectStack: (i: { html: string; headers: Record<string, string>; url: string | null; now: number }) => detectStack(i.html, i.headers, undefined, { ...(i.url ? { url: i.url } : {}), now: new Date(i.now) }),
    requiredText: (src: string) => stackRequiredText(src),
    parsePattern: (raw: string) => {
      const p = stackParsePattern(raw);
      return { src: p.src, need: p.need, version: p.version, weight: p.weight };
    },
    extractVersions: (i: { html: string; headers: Record<string, string> }) => extractVersions(i.html, i.headers),
    versionStatus: (i: { name: string; version: string; confidence: number; now: number }) => versionStatus(i.name, i.version, i.confidence, new Date(i.now)),
    compareVersions: (i: [string, string]) => compareVersions(i[0], i[1]),
    uncompilable: () =>
      webappanalyzerRules()
        .flatMap((r) => stackPatterns(r).filter(([, p]) => !stackCompile(p.src)).map(([, p]) => `${r.name} :: ${p.src}`))
        .sort(),
    needsHash: () => createHash("sha256").update(JSON.stringify(webappanalyzerRules().map((r) => stackPatterns(r).map(([, p]) => p.need)))).digest("hex"),
    corpus: (text: string) =>
      webappanalyzerRules().flatMap((r) =>
        stackPatterns(r).flatMap(([field, p], i) => {
          const re = stackCompile(p.src);
          const m = re ? re.exec(text) : null;
          return m ? [[r.name, field, i, m[0].slice(0, 100)]] : [];
        }),
      ),
  },
  // --- end native-enrich-stack
  // --- native-enrich-manual
  "manual-run.json": {
    ageDays: (i: { at: string | null; now: number }) => manualAgeDays(i.at, i.now),
    isFresh: (i: { part: ManualPartKey; at: string | null; now: number; force: boolean }) => manualIsFresh(i.part, i.at, i.now, i.force),
    freshText: (i: { part: ManualPartKey; days: number | null }) => manualFreshText(i.part, i.days),
    paidOffText: (part: ManualPartKey) => manualPaidOffText(part),
    providerList: (p: ManualPaidProvider[]) => manualProviderList(p),
    outcome: (i: { part: ManualPartKey; status: ManualOutcomeStatus; text: string | null; days: number | null }) => manualOutcome(i.part, i.status, i.text ?? undefined, i.days),
    estimateRows: (i: { calls: ManualPaidCalls; budgets: ManualProviderBudget[] }) => manualEstimateRows(i.calls, i.budgets),
    refusalText: (i: { calls: ManualPaidCalls; budgets: ManualProviderBudget[] }) => manualRefusalText(manualEstimateRows(i.calls, i.budgets).rows),
    buildEstimate: (i: { targets: number; toRun: number; fresh: number; calls: ManualPaidCalls; budgets: ManualProviderBudget[] }) => manualBuildEstimate(i),
    callAllowance: (i: { limits: ManualPaidCalls; ops: [string, ManualPaidProvider, number][] }) => {
      const a = new ManualCallAllowance(i.limits);
      const out = i.ops.map(([op, p, n]) => (op === "take" ? a.take(p, n) : op === "back" ? (a.giveBack(p, n), null) : a.remaining(p)));
      return { out, used: a.used() };
    },
    totalsOf: (items: ManualTargetResult[]) => manualTotalsOf(items),
    paidLine: (i: { paid: ManualPaidCalls; bought: string[] }) => manualPaidLine(i.paid, i.bought),
    runSentence: (i: { kind: ManualKind; items: ManualTargetResult[]; cancelled: boolean; done: number | null; paidLine: string | null }) =>
      manualRunSentence(i.kind, manualTotalsOf(i.items), { cancelled: i.cancelled, ...(i.done !== null ? { done: i.done } : {}), ...(i.paidLine !== null ? { paidLine: i.paidLine } : {}) }),
    readManualPayload: (p: Record<string, unknown>) => readManualPayload(p),
    uuids: (raw: unknown) => manualUuids(raw),
    estimateSentence: (i: { kind: ManualKind; e: ManualEstimate }) => estimateSentenceForParity(i.kind, i.e),
    nameParts: (c: { full_name: string | null; first_name: string | null; last_name: string | null }) => namePartsForParity(c),
  },
  // --- end native-enrich-manual
  "notification-emails.json": {
    notificationEmail: (i: { title: string; body: string | null; link: string | null; name: string | null; appUrl: string }) =>
      notificationEmail({ id: "x", user_id: "u", kind: "k", email: "a@b.test", title: i.title, body: i.body, link: i.link, name: i.name }, i.appUrl),
  },
};

// --- native-enrich-stack helpers
/** A rule's patterns in a fixed order: html, scriptSrc, scripts, url, then meta, header and cookie values. */
function stackPatterns(r: StackRule): [string, StackRule["html"][number]][] {
  return [
    ...r.html.map((p) => ["html", p] as [string, typeof p]),
    ...r.scriptSrc.map((p) => ["scriptSrc", p] as [string, typeof p]),
    ...r.scripts.map((p) => ["scripts", p] as [string, typeof p]),
    ...r.url.map((p) => ["url", p] as [string, typeof p]),
    ...r.meta.map(([, p]) => ["meta", p] as [string, typeof p]),
    ...r.headers.map(([, p]) => ["headers", p] as [string, typeof p]),
    ...r.cookies.map(([, p]) => ["cookies", p] as [string, typeof p]),
  ];
}
// --- end native-enrich-stack helpers
// --- native-enrich-profiles helpers
/** company-profile.json's pages: its profilePage inputs read as the profile reads them (links left out). */
function cpPages(): ProfilePage[] {
  const f = JSON.parse(readFileSync(join(DIR, "company-profile.json"), "utf8")) as { profilePage: { in: { url: string; html: string; kind: ProfilePage["kind"] } }[] };
  return f.profilePage.map((c) => {
    const { links: _links, ...page } = profilePage(c.in.url, c.in.html, c.in.kind);
    return page;
  });
}
/** profile-suggest.json's pages: each page's HTML read with sourceFromHtml, then the pasted text. */
const spPages = (i: { html: [string, string][]; pasted: string }): SourcePage[] => [...i.html.map(([url, html]) => sourceFromHtml(url, html)), { url: PASTED_URL, text: i.pasted }];
/** suggest.ts's sentenceAround (not exported): the snippet the rules keep, through rulesSuggest's own call. */
function sentenceAroundForParity(text: string, at: number, max = 220): string {
  const start = Math.max(text.lastIndexOf("\n", at), text.lastIndexOf(". ", at) + 1, 0);
  let end = text.slice(at).search(/\n|\. /);
  end = end < 0 ? text.length : at + end + 1;
  return text.slice(start, Math.min(end, start + max)).trim();
}
// --- end native-enrich-profiles helpers
// --- native-enrich-manual helpers: copies of apps/worker/src/tasks/manual-run.ts's private estimateSentence and nameParts.
function estimateSentenceForParity(kind: ManualKind, e: ManualEstimate): string {
  const what = kind === "enrich" ? "enrich" : "check";
  const n = (x: number) => x.toLocaleString("en-GB");
  return e.toRun === 0 ? `Everything is fresh: nothing to ${what}. Tick "Force everything" to run it anyway.` : `${n(e.toRun)} of ${n(e.targets)} to ${what}${e.fresh ? `, ${n(e.fresh)} ${e.fresh === 1 ? "part" : "parts"} still fresh` : ""}.`;
}
function namePartsForParity(c: { full_name: string | null; first_name: string | null; last_name: string | null }) {
  const full = (c.full_name ?? [c.first_name, c.last_name].filter(Boolean).join(" ")).trim();
  const [first, ...rest] = full.split(/\s+/);
  return { first: c.first_name ?? first ?? "", last: c.last_name ?? (rest.length ? rest.join(" ") : null), full };
}
// --- end native-enrich-manual helpers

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
