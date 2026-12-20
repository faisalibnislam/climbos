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
import type * as admin from "../admin.js";
import type * as afterwards from "../afterwards.js";
import type * as auth from "../auth.js";
import type * as credits from "../credits.js";
import type * as crons from "../crons.js";
import type * as emails from "../emails.js";
import type * as fixes from "../fixes.js";
import type * as folders from "../folders.js";
import type * as growth from "../growth.js";
import type * as hooks from "../hooks.js";
import type * as http from "../http.js";
import type * as keys from "../keys.js";
import type * as lib from "../lib.js";
import type * as mail from "../mail.js";
import type * as models from "../models.js";
import type * as money from "../money.js";
import type * as months from "../months.js";
import type * as problems from "../problems.js";
import type * as runs from "../runs.js";
import type * as same from "../same.js";
import type * as schedules from "../schedules.js";
import type * as shares from "../shares.js";
import type * as signIns from "../signIns.js";
import type * as standing from "../standing.js";
import type * as teams from "../teams.js";
import type * as topUp from "../topUp.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  access: typeof access;
  admin: typeof admin;
  afterwards: typeof afterwards;
  auth: typeof auth;
  credits: typeof credits;
  crons: typeof crons;
  emails: typeof emails;
  fixes: typeof fixes;
  folders: typeof folders;
  growth: typeof growth;
  hooks: typeof hooks;
  http: typeof http;
  keys: typeof keys;
  lib: typeof lib;
  mail: typeof mail;
  models: typeof models;
  money: typeof money;
  months: typeof months;
  problems: typeof problems;
  runs: typeof runs;
  same: typeof same;
  schedules: typeof schedules;
  shares: typeof shares;
  signIns: typeof signIns;
  standing: typeof standing;
  teams: typeof teams;
  topUp: typeof topUp;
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
