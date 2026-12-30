/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as access from "../access.js";
import type * as accountRules from "../accountRules.js";
import type * as admin from "../admin.js";
import type * as afterwards from "../afterwards.js";
import type * as agreement from "../agreement.js";
import type * as alerts from "../alerts.js";
import type * as appAccess from "../appAccess.js";
import type * as askFiles from "../askFiles.js";
import type * as assets from "../assets.js";
import type * as audiences from "../audiences.js";
import type * as auth from "../auth.js";
import type * as bodies from "../bodies.js";
import type * as bots from "../bots.js";
import type * as briefs from "../briefs.js";
import type * as channels from "../channels.js";
import type * as chatHeld from "../chatHeld.js";
import type * as chats from "../chats.js";
import type * as checks from "../checks.js";
import type * as comments from "../comments.js";
import type * as connections from "../connections.js";
import type * as copies from "../copies.js";
import type * as council from "../council.js";
import type * as councilRules from "../councilRules.js";
import type * as credits from "../credits.js";
import type * as crons from "../crons.js";
import type * as cut from "../cut.js";
import type * as days from "../days.js";
import type * as digest from "../digest.js";
import type * as doors from "../doors.js";
import type * as fake_gmail from "../fake/gmail.js";
import type * as fake_googleAds from "../fake/googleAds.js";
import type * as fake_index from "../fake/index.js";
import type * as fake_meta from "../fake/meta.js";
import type * as fake_oauth from "../fake/oauth.js";
import type * as fixes from "../fixes.js";
import type * as folders from "../folders.js";
import type * as freeMail from "../freeMail.js";
import type * as fromAds from "../fromAds.js";
import type * as gmail from "../gmail.js";
import type * as googleAds from "../googleAds.js";
import type * as hints from "../hints.js";
import type * as hooks from "../hooks.js";
import type * as http from "../http.js";
import type * as insights from "../insights.js";
import type * as intake from "../intake.js";
import type * as journeys from "../journeys.js";
import type * as keys from "../keys.js";
import type * as letters from "../letters.js";
import type * as lib from "../lib.js";
import type * as linkRules from "../linkRules.js";
import type * as links from "../links.js";
import type * as listen from "../listen.js";
import type * as localMcp from "../localMcp.js";
import type * as looks from "../looks.js";
import type * as mail from "../mail.js";
import type * as messages from "../messages.js";
import type * as meta from "../meta.js";
import type * as models from "../models.js";
import type * as money from "../money.js";
import type * as months from "../months.js";
import type * as named from "../named.js";
import type * as namedRules from "../namedRules.js";
import type * as names from "../names.js";
import type * as origins from "../origins.js";
import type * as outcomes from "../outcomes.js";
import type * as ownCritics from "../ownCritics.js";
import type * as ownLetters from "../ownLetters.js";
import type * as panelRules from "../panelRules.js";
import type * as panels from "../panels.js";
import type * as passRules from "../passRules.js";
import type * as passes from "../passes.js";
import type * as pictures from "../pictures.js";
import type * as play from "../play.js";
import type * as portals from "../portals.js";
import type * as problems from "../problems.js";
import type * as projects from "../projects.js";
import type * as providers from "../providers.js";
import type * as reads from "../reads.js";
import type * as ready from "../ready.js";
import type * as reportCheck from "../reportCheck.js";
import type * as requests from "../requests.js";
import type * as reviewRules from "../reviewRules.js";
import type * as reviews from "../reviews.js";
import type * as runs from "../runs.js";
import type * as same from "../same.js";
import type * as savedSearches from "../savedSearches.js";
import type * as schedules from "../schedules.js";
import type * as search from "../search.js";
import type * as senders from "../senders.js";
import type * as shares from "../shares.js";
import type * as signIns from "../signIns.js";
import type * as sizes from "../sizes.js";
import type * as smoke from "../smoke.js";
import type * as spending from "../spending.js";
import type * as studies from "../studies.js";
import type * as studyEnd from "../studyEnd.js";
import type * as teams from "../teams.js";
import type * as toCredits from "../toCredits.js";
import type * as topUp from "../topUp.js";
import type * as trafficRules from "../trafficRules.js";
import type * as uploads from "../uploads.js";
import type * as votes from "../votes.js";
import type * as wake from "../wake.js";
import type * as watches from "../watches.js";
import type * as workFiles from "../workFiles.js";
import type * as works from "../works.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  access: typeof access;
  accountRules: typeof accountRules;
  admin: typeof admin;
  afterwards: typeof afterwards;
  agreement: typeof agreement;
  alerts: typeof alerts;
  appAccess: typeof appAccess;
  askFiles: typeof askFiles;
  assets: typeof assets;
  audiences: typeof audiences;
  auth: typeof auth;
  bodies: typeof bodies;
  bots: typeof bots;
  briefs: typeof briefs;
  channels: typeof channels;
  chatHeld: typeof chatHeld;
  chats: typeof chats;
  checks: typeof checks;
  comments: typeof comments;
  connections: typeof connections;
  copies: typeof copies;
  council: typeof council;
  councilRules: typeof councilRules;
  credits: typeof credits;
  crons: typeof crons;
  cut: typeof cut;
  days: typeof days;
  digest: typeof digest;
  doors: typeof doors;
  "fake/gmail": typeof fake_gmail;
  "fake/googleAds": typeof fake_googleAds;
  "fake/index": typeof fake_index;
  "fake/meta": typeof fake_meta;
  "fake/oauth": typeof fake_oauth;
  fixes: typeof fixes;
  folders: typeof folders;
  freeMail: typeof freeMail;
  fromAds: typeof fromAds;
  gmail: typeof gmail;
  googleAds: typeof googleAds;
  hints: typeof hints;
  hooks: typeof hooks;
  http: typeof http;
  insights: typeof insights;
  intake: typeof intake;
  journeys: typeof journeys;
  keys: typeof keys;
  letters: typeof letters;
  lib: typeof lib;
  linkRules: typeof linkRules;
  links: typeof links;
  listen: typeof listen;
  localMcp: typeof localMcp;
  looks: typeof looks;
  mail: typeof mail;
  messages: typeof messages;
  meta: typeof meta;
  models: typeof models;
  money: typeof money;
  months: typeof months;
  named: typeof named;
  namedRules: typeof namedRules;
  names: typeof names;
  origins: typeof origins;
  outcomes: typeof outcomes;
  ownCritics: typeof ownCritics;
  ownLetters: typeof ownLetters;
  panelRules: typeof panelRules;
  panels: typeof panels;
  passRules: typeof passRules;
  passes: typeof passes;
  pictures: typeof pictures;
  play: typeof play;
  portals: typeof portals;
  problems: typeof problems;
  projects: typeof projects;
  providers: typeof providers;
  reads: typeof reads;
  ready: typeof ready;
  reportCheck: typeof reportCheck;
  requests: typeof requests;
  reviewRules: typeof reviewRules;
  reviews: typeof reviews;
  runs: typeof runs;
  same: typeof same;
  savedSearches: typeof savedSearches;
  schedules: typeof schedules;
  search: typeof search;
  senders: typeof senders;
  shares: typeof shares;
  signIns: typeof signIns;
  sizes: typeof sizes;
  smoke: typeof smoke;
  spending: typeof spending;
  studies: typeof studies;
  studyEnd: typeof studyEnd;
  teams: typeof teams;
  toCredits: typeof toCredits;
  topUp: typeof topUp;
  trafficRules: typeof trafficRules;
  uploads: typeof uploads;
  votes: typeof votes;
  wake: typeof wake;
  watches: typeof watches;
  workFiles: typeof workFiles;
  works: typeof works;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {};
