// @climbos/leads: free lead discovery and website enrichment, the first step
// of the enrichment waterfall (paid lookups come later, elsewhere).

export type { Company, Tech, WebsiteFacts } from "./types";
export { braveSearch, findLinkedInCompany, findLinkedInProfile, linkedInCompanyUrl, linkedInProfileUrl, pickProfile, serperSearch, webSearchFor, type ProfileMatch, type SearchProvider, type SearchResult, type WebSearch } from "./profile-search";
export {
  findLocalBusinesses,
  isOnlineOnlyCategory,
  OSM_ATTRIBUTION,
  ONLINE_ONLY_NOTICE,
  resolveSearchArea,
  searchOpenStreetMap,
  type Bbox,
  type FoundBusinesses,
  type Locality,
  type SearchArea,
} from "./osm";
// Overture Maps Places: the SQL and mapping only. The worker runs the SQL with DuckDB.
export {
  latestOvertureRelease,
  OVERTURE_ATTRIBUTION,
  overtureMatchFor,
  searchOverture,
  type OvertureQuery,
  type OvertureRelease,
  type OvertureRow,
} from "./overture";
export { mergeCompanies } from "./merge";
// Public registers for Find in the US: the NPI registry (healthcare organisations) and city licence data.
export { buildNpiRequests, NPI_ATTRIBUTION, npiApplies, npiKindFor, parseNpiResponse, searchNpi } from "./npi";
export {
  buildLicenceQuery,
  isLicenceDatasetUrl,
  LICENCE_CITIES,
  licenceApplies,
  licenceCitiesFor,
  licenceKindKey,
  licenceMatchFor,
  licenceTargets,
  parseLicenceResponse,
  searchLicences,
  type LicenceCity,
  type LicenceResult,
} from "./licences";
export { usLocalities, usStateCode, type UsLocality } from "./us-states";
export { enrichFromWebsite, MAX_RENDERS_PER_SITE, type StackDetector } from "./website";
export { looksClientRendered, visibleTextLength, type PageRenderer, type RenderVerdict } from "./render";
export {
  createWebSearch,
  memorySearchCache,
  searchCacheKey,
  parseDataForSeoKey,
  dataForSeoLive,
  dataForSeoPost,
  dataForSeoGet,
  parseDataForSeoOrganic,
  parseDataForSeoNews,
  SearchBudgetError,
  SearchUnavailableError,
  DataForSeoError,
  SEARCH_PURPOSES,
  SEARCH_PURPOSE_LABEL,
  SEARCH_PROVIDER_LABEL,
  SEARCH_TTL_DAYS,
  DATAFORSEO_API,
  type WebSearchService,
  type WebSearchOptions,
  type SearchCache,
  type SearchMeter,
  type SearchKeys,
  type SearchKind,
  type SearchPurpose,
  type SearchProviderId,
  type CachedSearch,
  type DataForSeoLogin,
} from "./web-search";
export {
  websiteFromKnownPlaces,
  companyDomainFromEmail,
  domainFromEmails,
  websiteFromValue,
  osmWebsite,
  wikidataWebsite,
  wikidataWebsiteQuery,
  type WebsiteCandidate,
  type WebsiteSource,
  type WebsiteFallbackDeps,
  type WebsiteFallbackInput,
} from "./website-fallback";
export { guessEmails } from "./emails";
export { detectTech } from "./tech";

// People, email patterns, verification, the enrichment waterfall and scoring.
export { splitName, seniorityOf, bySeniority, type PersonName, type Seniority } from "./names";
export { inferEmailPattern, candidateEmails, buildEmail, patternsMatching, hostOf, type InferredPattern } from "./pattern";
export type { PatternId } from "./emails";
export { classifyEmail } from "./emails";
export {
  checkEmail,
  mailDomainFor,
  parentDomains,
  isValidEmailSyntax,
  isDisposableDomain,
  isRoleAddress,
  nodeMxResolver,
  toDbStatus,
  type EmailCheck,
  type EmailStatus,
  type DbEmailStatus,
  type MxResolver,
  type MxRecord,
} from "./verify";
export { DISPOSABLE_DOMAINS, DISPOSABLE_DOMAINS_SOURCE } from "./disposable-domains";
export { reacherVerify, reacherClient, parseReacherKey, ReacherError, type ReacherOptions, type ReacherVerdict, type ReacherConfig, type ReacherClientOptions } from "./reacher";
export {
  betterContactEnrich,
  BetterContactError,
  BETTERCONTACT_UNVERIFIED,
  BETTERCONTACT_BATCH,
  betterContactBatch,
  betterContactCacheKey,
  type BetterContactBatchOutcome,
  type BetterContactFound,
  type BetterContactRequest,
  type PaidLookupCache,
  type BetterContactInput,
  type BetterContactOptions,
  type BetterContactResult,
} from "./bettercontact";
export { runWaterfall, findPersonEmail, type StepLog, type WaterfallStep, type EmailFinding, type PersonEmailInput, type PersonEmailDeps, type EmailProvider, type EmailProviderStep } from "./waterfall";
export { enrichCompanyPeople, enrichCompanyWithoutWebsite, matchEmailToPerson, type CompanyEnrichment, type EnrichCompanyDeps, type FoundPerson } from "./people";
export { scoreLead, profileFromBusiness, scoreProfileFrom, scoreStoredCompany, SCORE_WEIGHTS, SCORE_BONUS, type ScoreFactor, type ScoreInput, type ScoreProfile, type LeadScore, type ScoreReason, type StoredCompany, type LookalikeInput } from "./score";
export {
  parseCsv,
  toCsv,
  csvCell,
  guessMapping,
  parseConsent,
  mapCompanies,
  mapPeople,
  COMPANY_FIELDS,
  PEOPLE_FIELDS,
  type ColumnMapping,
  type Consent,
  type ImportKind,
  type ImportedCompany,
  type ImportedPerson,
} from "./csv";
export { politeMap, type PoliteOptions, type PoliteResult } from "./polite";
export { enrichmentSentence, planEnrichmentWrite, type EnrichmentWrite, type ExistingCompany, type ExistingContact, type ContactWrite, type LogWrite, type Provenance } from "./persist";

// Buying signals: public job boards, website changes. Company facts from open registries.
export {
  detectAtsBoards,
  fetchHiring,
  findHiring,
  summariseJobs,
  parseGreenhouse,
  parseLever,
  parseAshby,
  parseWorkable,
  parseSmartRecruiters,
  parseRecruitee,
  parsePersonioXml,
  parseTeamtailorRss,
  parseWorkday,
  parseBambooHr,
  parseBreezy,
  parsePinpoint,
  parseJobPostingsJsonLd,
  websiteBoard,
  fetchJobs,
  findHiringJobs,
  feedUrl,
  robotsAllowed,
  describeHiring,
  hiringReason,
  hiringSignal,
  newCitySignals,
  problemMatchSignals,
  PROVIDER_LABEL,
  type AtsBoard,
  type AtsProvider,
  type BoardJobs,
  type HiringSummary,
  type HiringOptions,
  type Job,
  type SignalDraft,
} from "./hiring";
// Buying-intent detectors on public registers and the news (the scorer is in ./intent).
export {
  detectSecSignals,
  detectDirectorChanges,
  directorAppointments,
  detectNpiExpansion,
  npiExpansion,
  npiNameUrl,
  parseSecSearch,
  pickFiler,
  filerKey,
  usStateOf,
  distinctiveName,
  secSearchUrl,
  money as formatMoneyShort,
  REGISTER_WINDOW_DAYS,
  type RegisterCompany,
  type SecHit,
  type SecOptions,
} from "./signals-registers";
// 1.1.02: public job boards (Remote OK, USAJOBS) as hiring signals.
export { BOARD_LABEL, REMOTE_OK, USAJOBS, boardSignals, matchPostings, parseRemoteOk, parseUsajobs, parseUsajobsKey, readRemoteOk, remoteOkClient, searchUsajobs, usajobsClient, type BoardCompany, type BoardPosting } from "./job-boards";
// 1.1.02: GDELT for monitored topics and the team's Google Alerts feeds (the daily news watch).
export { alertArticles, cleanAlertFeeds, signalsForCompanies, unwrapGoogleLink, GOOGLE_ALERTS_FEED, MAX_ALERT_FEEDS, type WatchedCompany } from "./news-watch";
export { detectNews, askGdelt, gdeltQueryUrl, newsSignals, newsClassSignal, parseGdelt, gdeltUrl, gdeltDate, articleMatch, headlineNames, newsworthy, newsQueryName, classifyHeadline, newsDate, serperNews, braveNews, newsSearchFor, GDELT_ATTRIBUTION, GDELT_GAP_MS, GDELT_RETRY_MS, NEWS_SEARCH_GAP_MS, NEWS_MAX_AGE_DAYS, CORROBORATING_PUBLISHERS, type GdeltArticle, type NewsArticle, type NewsSearch, type NewsSource, type NewsClass, type DetectNewsOptions } from "./signals-news";
export { snapshotSite, normalisePageText, hashText, hashBasis, changeSnippet, pageChangeSignal, SNAPSHOT_CHARS, type PageSnapshot, type SiteSnapshot, type WatchedPageKind, type SnapshotOptions } from "./watch";
export { watchPagesFromLinks } from "./website";
export { employeeRange, mergeFacts, NATIONAL_REGISTERS, type CompanyFacts, type FactField, type FactSource, type NationalRegister } from "./facts";
export { lookupCompanyFacts, REGISTER_OF_COUNTRY, type RegistryCompany, type RegistryDeps, type RegistryOutcome } from "./registry";
// The national registers added in 1.1.02 (Norway, France, Finland, Australia) and their shared matching and change rules.
export { pickRegisterMatch, registerChanges, registerCountry, officerHash, websiteDomain, type RegisterReading, type RegisterCandidate } from "./registry-match";
export { BRREG, brregClient, brregLookup, brregRead, brregRole, brregUrl } from "./brreg";
export { RECHERCHE_ENTREPRISES, rechercheClient, rechercheLookup, rechercheRead, annuaireUrl } from "./recherche-entreprises";
export { PRH, prhClient, prhLookup, prhRead, ytjUrl } from "./prh";
export { ABR, abrClient, abrLookup, abrRead, abnUrl } from "./abr";
export { wikidataLookup, parseWikidata, wikidataQuery, websiteVariants } from "./wikidata";
export { companiesHouseLookup, pickCompaniesHouseMatch, parseDirectors, parseCompaniesHouseProfile, officerDisplayName, sicDescription, isUkCompany, companiesHouseUrl, type Director } from "./companies-house";
export { edgarLookup, cachedEdgarTickers, matchTicker, parseTickers, parseSubmissions, mayBeUsCompany, secCompanyUrl, type EdgarTicker } from "./edgar";
export { gleifLookup, pickGleifMatch, parseGleifRecord, legalNameKey, gleifCountry, countryCode, gleifRecordUrl, type GleifRecord, type GleifMatch } from "./gleif";
export { nameSimilarity, normaliseCompanyName, domainMatchesName } from "./company-names";
export { discoverCompaniesOnWeb, companyNameFromTitle, findCompanyWebsite, WEB_ATTRIBUTION, type FoundWebsite } from "./web-discovery";
// Recently funded US companies from SEC EDGAR Form D filings.
export {
  filterFunded,
  findRecentlyFunded,
  formDFilingUrl,
  formDSearchUrl,
  formDTextQuery,
  formDXmlUrl,
  industryGroupOf,
  latestPerIssuer,
  parseFormDSearch,
  parseFormDXml,
  validSecUserAgent,
  windowDates,
  FORM_D_ATTRIBUTION,
  FORM_D_INDUSTRIES,
  FORM_D_NOT_SET_UP,
  FORM_D_WINDOWS,
  SecRefusedError,
  US_STATES,
  type FormDDetails,
  type FormDFiling,
  type FormDHit,
  type FormDIndustry,
  type FormDPerson,
  type FormDQuery,
  type FormDSearchResult,
  type FormDWindow,
  type FundedCompany,
} from "./form-d";

export { flagProspects, publicFlag, flagFromOsmTags, flagFromOverture, isLikelyProspect, CHAIN_REPEAT } from "./prospect-flags";
export { BOT_USER_AGENT, assertPublicUrl } from "./http";
// Free public sources (plan stage 2c): DNS records, phone checks, feeds, the Wayback Machine, crt.sh,
// government awards, GitHub and Hacker News.
export { memorySourceCache, cachedLookup, bareDomain, type SourceCache } from "./source-cache";
export { DNS_RULES, detectDnsTools, dnsToolNames, dnsToolSignals, lookupDnsRecords, mergeDnsTech, nodeDnsResolver, readDnsTools, spfDomains, type DnsResolver, type DnsRule, type DnsTool } from "./dns-tools";
export { checkPhone, checkPhones, describePhoneCheck, phoneRegion, PHONE_TYPE_LABEL, type CheckedPhone, type PhoneCheck, type PhoneType } from "./phones";
export { discoverFeeds, feedLinksFromHtml, feedSignals, feedState, parseFeed, readFeed, type Feed, type FeedPost } from "./feeds";
export { cdxUrl, contentText, parseCdx, pageHistory, readWayback, summariseCaptures, waybackSignals, withoutSiteWide, WaybackRefusedError, WAYBACK_GAP_MS, type PageHistory, type PageText, type WatchedPage } from "./wayback";
export { CRTSH_GAP_MS, CrtShError, crtShSignals, crtShState, parseCrtSh, readCrtSh, subdomainMeaning, type CertName } from "./crtsh";
// Batch 2: government contracts and grants, GitHub and Hacker News.
export { formatAmount, GOV_GAP_MS, GovRefusedError, govNameKeys, govSignals, govState, matchQuality, readGovAwards, readUkAwards, readUsAwards, sameCompanyName, type GovAward, type GovState, type MatchQuality } from "./gov-awards";
export { GITHUB_GAP_MS, GitHubLimitError, githubCandidates, githubSignals, githubState, githubTech, mergeGithubTech, readGitHub, type GitHubReading, type GitHubState } from "./github-org";
export { HN_GAP_MS, HackerNewsError, hackerNewsSignals, hackerNewsState, readHackerNews, type HnReading, type HnState } from "./hackernews";
export {
  ALL_SOURCES_ON,
  applies as sourceApplies,
  ENRICH_SOURCE_LIMIT_MS,
  githubLinksIn,
  readSitePages,
  RUNNERS as SOURCE_RUNNERS,
  runCompanySources,
  siteInfoFromFacts,
  SOURCE_IDS,
  SOURCE_SETTING,
  type SiteInfo,
  type SourceDeps,
  type SourceFlags,
  type SourceId,
  type SourceRun,
  type SourcesOutcome,
  type SourceStates,
} from "./company-sources";
// Common Crawl's copy of a site, when the live one can't be read (plan stage 2c item 7).
export {
  archiveFetch,
  ccDate,
  cdxQueryUrl,
  COMMON_CRAWL_SETTING,
  CommonCrawlError,
  describeArchive,
  fetchCapture,
  findCaptures,
  latestCrawls,
  parseCdxLines,
  parseCollinfo,
  parseWarcRecord,
  readArchivedSite,
  type ArchivedSite,
  type ArchiveInfo,
  type Capture as CcCapture,
  type Crawl as CcCrawl,
} from "./commoncrawl";
export { looksLikeBotWall } from "./website";
// Reading the team's own website for its business profile suggestions (apps/worker/src/tasks/business-profile-suggest.ts).
export { loadRobots, sameSite, normaliseStart, isHtml, type Robots } from "./website";
export { safeFetch, BlockedUrlError } from "./http";
