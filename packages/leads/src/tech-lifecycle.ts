// When a technology's version is current, outdated or past its end of life.
//
// A small, dated table: release cycles with their end-of-life date and the
// newest release in each, for the technologies whose versions climbOS reads
// from pages (tech-versions.ts). Data as of LIFECYCLE_AS_OF, from
// endoflife.date (https://endoflife.date, MIT licence; API
// https://endoflife.date/api/<product>.json, fetched on that date), which
// cites each vendor's own policy:
//   WordPress  https://wordpress.org/download/releases/ (only the newest branch gets
//              full support; older branches get security backports, so they are
//              outdated, not end of life, until endoflife.date dates them)
//   PHP        https://www.php.net/supported-versions.php
//   jQuery     https://jquery.com/support/
//   Bootstrap  https://github.com/twbs/release
//   Magento    https://experienceleague.adobe.com/docs/commerce-operations/release/planning/lifecycle-policy.html
//   Drupal     https://www.drupal.org/about/core/policies/core-release-cycles/schedule
//   Joomla     https://docs.joomla.org/Joomla!_CMS_versions
//   React      https://react.dev/community/versioning-policy
//   Next.js    https://nextjs.org/support-policy
//   nginx      https://nginx.org/en/download.html
//   Apache     https://httpd.apache.org/
// Refresh: fetch the API again, replace the rows and LIFECYCLE_AS_OF. Never add
// a row without a source.
//
// Each row: [cycle, end of life ("YYYY-MM-DD", "yes" when ended without a
// date, null while supported), newest release in the cycle]. Newest cycle first.
// Safe in the browser.

export const LIFECYCLE_AS_OF = "2026-12-01";
export const LIFECYCLE_SOURCE = "endoflife.date";

type Row = [cycle: string, eol: string | null, latest: string];

const TABLE: Record<string, Row[]> = {
  "wordpress": [["7.1", null, "7.1.5"], ["7.0", null, "7.0.9"], ["6.9", null, "6.9.12"], ["6.8", null, "6.8.13"], ["6.7", null, "6.7.12"], ["6.6", null, "6.6.12"], ["6.5", null, "6.5.15"], ["6.4", null, "6.4.15"], ["6.3", null, "6.3.15"], ["6.2", null, "6.2.16"], ["6.1", null, "6.1.17"], ["6.0", null, "6.0.19"], ["5.9", null, "5.9.21"], ["5.8", null, "5.8.20"], ["5.7", null, "5.7.22"], ["5.6", null, "5.6.24"], ["5.5", null, "5.5.25"], ["5.4", null, "5.4.26"], ["5.3", null, "5.3.28"], ["5.2", null, "5.2.31"], ["5.1", null, "5.1.29"], ["5.0", null, "5.0.32"], ["4.9", null, "4.9.36"], ["4.8", null, "4.8.35"], ["4.7", null, "4.7.40"], ["4.6", "2025-07-31", "4.6.30"], ["4.5", "2025-07-31", "4.5.33"], ["4.4", "2025-07-31", "4.4.34"], ["4.3", "2025-07-31", "4.3.35"], ["4.2", "2025-07-31", "4.2.39"], ["4.1", "2025-07-31", "4.1.42"], ["4.0", "2022-12-01", "4.0.38"], ["3.9", "2022-12-01", "3.9.40"], ["3.8", "2022-12-01", "3.8.41"], ["3.7", "2022-12-01", "3.7.41"], ["3.6", "2013-10-24", "3.6.1"], ["3.5", "2013-08-01", "3.5.2"], ["3.4", "2012-12-11", "3.4.2"], ["3.3", "2012-06-13", "3.3.3"], ["3.2", "2011-12-12", "3.2.1"], ["3.1", "2011-07-04", "3.1.4"], ["3.0", "2011-02-23", "3.0.6"], ["2.9", "2010-06-17", "2.9.2"], ["2.8", "2009-12-18", "2.8.6"], ["2.7", "2009-09-10", "2.7.1"], ["2.6", "2008-12-10", "2.6.5"], ["2.5", "2008-07-14", "2.5.1"], ["2.3", "2008-03-29", "2.3.3"], ["2.2", "2007-09-24", "2.2.3"], ["2.1", "2007-09-24", "2.1.3"], ["2.0", "2007-08-05", "2.0.11"], ["1.5", "2005-12-26", "1.5.2"], ["1.2", "2005-02-17", "1.2.1"], ["1.0", "2004-05-22", "1.0.2"], ["0.72", "2004-01-03", "0.72"], ["0.71", "2003-10-11", "0.711"]],
  "php": [["8.6", "2030-12-31", "8.6.0"], ["8.5", "2029-12-31", "8.5.13"], ["8.4", "2028-12-31", "8.4.28"], ["8.3", "2027-12-31", "8.3.37"], ["8.2", "2026-12-31", "8.2.36"], ["8.1", "2025-12-31", "8.1.34"], ["8.0", "2023-11-26", "8.0.30"], ["7.4", "2022-11-28", "7.4.33"], ["7.3", "2021-12-06", "7.3.33"], ["7.2", "2020-11-30", "7.2.34"], ["7.1", "2019-12-01", "7.1.33"], ["7.0", "2019-01-10", "7.0.33"], ["5.6", "2018-12-31", "5.6.40"], ["5.5", "2016-07-21", "5.5.38"], ["5.4", "2015-09-14", "5.4.45"], ["5.3", "2014-08-14", "5.3.29"], ["5.2", "2011-01-06", "5.2.17"], ["5.1", "2006-08-24", "5.1.6"], ["4.4", "2008-08-07", "4.4.9"], ["5.0", "2005-09-05", "5.0.5"], ["4.3", "2005-03-31", "4.3.11"], ["4.2", "2002-09-06", "4.2.3"], ["4.1", "2002-03-12", "4.1.2"], ["4.0", "2001-06-23", "4.0.6"]],
  "jquery": [["4", null, "4.1.0"], ["3", null, "3.8.0"], ["2", "yes", "2.2.4"], ["1", "yes", "1.12.4"]],
  "bootstrap": [["5", null, "5.3.9"], ["4", "2023-01-01", "4.6.2"], ["3", "2019-07-24", "3.4.1"], ["2", "2013-08-19", "2.3.2"]],
  "magento": [["2.4.9", null, "2.4.9"], ["2.4.8", null, "2.4.8"], ["2.4.7", null, "2.4.7"], ["2.4.6", null, "2.4.6"], ["2.4.5", "2024-11-25", "2.4.5"], ["2.4.4", "2024-11-25", "2.4.4"], ["2.4.3", "2022-11-28", "2.4.3"], ["2.4.2", "2022-11-28", "2.4.2"], ["2.4.1", "2022-11-28", "2.4.1"], ["2.4.0", "2022-11-28", "2.4.0"], ["2.3", "2022-09-30", "2.3.7"], ["2.2", "2019-12-01", "2.2.11"], ["2.1", "2019-06-01", "2.1.18"], ["2.0", "2018-03-01", "2.0.18"], ["1.9", "2020-06-01", "1.9.4.3"], ["1.8", "2020-06-01", "1.8.1.0"], ["1.7", "2020-06-01", "1.7.0.2"], ["1.6", "2020-06-01", "1.6.2.0"], ["1.5", "2020-06-01", "1.5.1.0"], ["1.4", "2012-02-01", "1.4.2.0"], ["1.3", "2011-03-01", "1.3.3.0"], ["1.2", "2010-12-01", "1.2.1.2"], ["1.1", "2010-07-01", "1.1.8"], ["1.0", "2010-03-01", "1.0.0"]],
  "drupal": [["11.4", "2027-04-21", "11.4.14"], ["11.3", "2026-12-09", "11.3.23"], ["10.6", "2026-12-09", "10.6.23"], ["11.2", "2026-07-01", "11.2.14"], ["10.5", "2026-07-01", "10.5.12"], ["10.4", "2025-12-17", "10.4.10"], ["11.1", "2025-12-17", "11.1.10"], ["11.0", "2025-06-16", "11.0.13"], ["10.3", "2025-06-16", "10.3.14"], ["10.2", "2024-12-17", "10.2.12"], ["10.1", "2024-06-20", "10.1.8"], ["10.0", "2023-12-15", "10.0.11"], ["9.5", "2023-11-01", "9.5.11"], ["9.4", "2023-06-21", "9.4.15"], ["9.3", "2022-12-14", "9.3.22"], ["9.2", "2022-06-15", "9.2.21"], ["9.1", "2021-12-08", "9.1.15"], ["9.0", "2021-06-16", "9.0.14"], ["8.9", "2021-11-02", "8.9.20"], ["8.8", "2020-12-01", "8.8.12"], ["7", "2025-01-05", "7.103"]],
  "joomla": [["6", "2029-10-16", "6.2.1"], ["5", "2027-10-12", "5.4.11"], ["4", "2025-10-14", "4.4.14"], ["3", "2023-08-17", "3.10.12"]],
  "react": [["19", null, "19.3.1"], ["18", null, "18.3.1"], ["17", null, "17.0.2"], ["16", null, "16.14.0"], ["15", null, "15.7.0"]],
  "nextjs": [["16", "2027-10-22", "16.4.6"], ["15", "2027-01-31", "15.5.29"], ["14", "2025-10-26", "14.2.35"], ["13", "2024-12-21", "13.5.11"], ["12", "2022-11-21", "12.3.7"], ["11", "2022-01-27", "11.1.4"], ["10", "2021-06-15", "10.2.3"], ["9", "2020-10-27", "9.5.5"]],
  "nginx": [["1.31", null, "1.31.10"], ["1.30", null, "1.30.8"], ["1.29", "2026-05-13", "1.29.8"], ["1.28", "2026-04-14", "1.28.3"], ["1.27", "2025-06-24", "1.27.5"], ["1.26", "2025-04-23", "1.26.3"], ["1.25", "2024-05-29", "1.25.5"], ["1.24", "2024-04-23", "1.24.0"], ["1.23", "2023-05-23", "1.23.4"], ["1.22", "2023-04-11", "1.22.1"], ["1.21", "2022-06-21", "1.21.6"], ["1.20", "2022-05-24", "1.20.2"], ["1.19", "2021-05-25", "1.19.10"], ["1.18", "2021-04-20", "1.18.0"], ["1.17", "2020-05-26", "1.17.10"], ["1.16", "2020-04-20", "1.16.1"], ["1.15", "2019-05-21", "1.15.12"], ["1.14", "2019-04-23", "1.14.2"], ["1.13", "2018-06-05", "1.13.12"], ["1.12", "2018-04-17", "1.12.2"], ["1.11", "2017-04-25", "1.11.13"], ["1.10", "2017-04-12", "1.10.3"], ["1.9", "2016-05-24", "1.9.15"], ["1.8", "2016-04-26", "1.8.1"], ["1.7", "2015-04-28", "1.7.12"], ["1.6", "2015-04-21", "1.6.3"], ["1.5", "2014-04-24", "1.5.13"], ["1.4", "2014-04-24", "1.4.7"], ["1.3", "2013-05-07", "1.3.16"], ["1.2", "2013-04-24", "1.2.9"]],
  "apache-http-server": [["2.4", null, "2.4.71"], ["2.2", "2017-07-11", "2.2.34"], ["2.0", "2013-07-10", "2.0.65"], ["1.3", "2010-02-03", "1.3.42"]],
};

/** climbOS's technology names (own rules and webappanalyzer's) for each product in the table. */
export const LIFECYCLE_PRODUCT: Record<string, string> = {
  wordpress: "wordpress",
  php: "php",
  jquery: "jquery",
  bootstrap: "bootstrap",
  magento: "magento",
  drupal: "drupal",
  joomla: "joomla",
  react: "react",
  "next.js": "nextjs",
  nginx: "nginx",
  apache: "apache-http-server",
  "apache http server": "apache-http-server",
};

export type VersionStatus = "current" | "outdated" | "eol";

export type VersionVerdict = {
  status: VersionStatus;
  /** How sure the verdict is (0..1): the version's own confidence, lowered when the version is less precise than the table. */
  confidence: number;
  /** The newest release (overall), for "outdated" wording. */
  latest: string;
  /** The cycle's end-of-life date, when it has one. */
  eol: string | null;
  /** One line saying why, with the table's date and source. */
  why: string;
};

/** Compares dotted versions numerically ("6.10" > "6.9"); missing parts count as 0. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.-]/).map((x) => Number.parseInt(x, 10));
  const pb = b.split(/[.-]/).map((x) => Number.parseInt(x, 10));
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = Number.isFinite(pa[i]) ? pa[i]! : 0;
    const y = Number.isFinite(pb[i]) ? pb[i]! : 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

const numeric = (v: string) => (v.match(/^\d+(?:\.\d+)*/) ?? [""])[0];

/** Whether the table knows this technology. */
export const hasLifecycle = (name: string) => !!LIFECYCLE_PRODUCT[name.toLowerCase()];

/**
 * Current, outdated or end of life, for a version read with the given
 * confidence; null when the table doesn't know the technology or the version
 * is too vague to say (Magento "2" while 2.4.9 is supported).
 */
export function versionStatus(name: string, version: string, confidence: number, now: Date = new Date()): VersionVerdict | null {
  const product = LIFECYCLE_PRODUCT[name.toLowerCase()];
  const rows = product ? TABLE[product] : undefined;
  const v = numeric(version);
  if (!rows?.length || !v) return null;
  const today = now.toISOString().slice(0, 10);
  const ended = (r: Row) => r[1] === "yes" || (r[1] !== null && r[1] <= today);
  // The cycles this version belongs to: exactly one when it is at least as precise as the cycle,
  // several when it is vaguer ("10" for Drupal's 10.x cycles).
  const exact = rows.filter((r) => v === r[0] || v.startsWith(`${r[0]}.`));
  const vague = exact.length ? [] : rows.filter((r) => r[0].startsWith(`${v}.`));
  const matched = exact.length ? exact.slice(0, 1) : vague;
  if (!matched.length) return null;
  const newest = [...rows].sort((a, b) => compareVersions(b[0], a[0]))[0]!;
  const latest = newest[2];
  const asOf = `(${LIFECYCLE_SOURCE}, ${LIFECYCLE_AS_OF})`;
  const conf = Math.round(confidence * (exact.length ? 1 : 0.8) * 100) / 100;
  if (matched.every(ended)) {
    const eol = matched.map((r) => r[1]).filter((d): d is string => !!d && d !== "yes").sort().at(-1) ?? null;
    return { status: "eol", confidence: conf, latest, eol, why: `${name} ${version} is past its end of life${eol ? ` (${eol})` : ""} ${asOf}` };
  }
  if (!matched.includes(newest)) {
    return { status: "outdated", confidence: conf, latest, eol: matched[0]![1] === "yes" ? null : matched[0]![1], why: `${name} ${version} is behind the newest release, ${latest} ${asOf}` };
  }
  if (!exact.length) return null;
  const row = exact[0]!;
  // Same cycle as the newest: outdated only when a newer patch release is known and the version names its patch level.
  if (v.split(".").length > row[0].split(".").length && compareVersions(v, row[2]) < 0) {
    return { status: "outdated", confidence: conf, latest, eol: row[1] === "yes" ? null : row[1], why: `${name} ${version} is behind the newest release, ${latest} ${asOf}` };
  }
  return { status: "current", confidence: conf, latest, eol: row[1] === "yes" ? null : row[1], why: `${name} ${version} is the newest release line ${asOf}` };
}
