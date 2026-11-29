// Reads feedback from a pasted or uploaded spreadsheet (CSV, TSV or
// semicolon-separated), with or without a header row.

/** RFC 4180 parsing: quoted fields may hold the delimiter, line breaks and doubled quotes. */
export function parseDelimited(input: string, delimiter?: string): string[][] {
  const text = input.replace(/^﻿/, "");
  const firstLine = text.split(/\r?\n/, 1)[0] ?? "";
  const d = delimiter ?? (["\t", ";", ","] as const).reduce((best, c) => (firstLine.split(c).length > firstLine.split(best).length ? c : best), ",");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
    } else if (ch === '"' && field === "") quoted = true;
    else if (ch === d) {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.map((r) => r.map((f) => f.trim())).filter((r) => r.some((f) => f !== ""));
}

export type FeedbackRow = { text: string; rating: number | null; createdAt: string | null; source: string | null; author: string | null; email: string | null; externalId: string | null };

const ALIASES: Record<keyof FeedbackRow, string[]> = {
  text: ["text", "feedback", "comment", "comments", "review", "review text", "body", "message", "content", "response", "answer", "description", "notes"],
  rating: ["rating", "stars", "star rating", "score", "rate"],
  createdAt: ["date", "created", "created at", "created_at", "submitted", "submitted at", "timestamp", "time", "review date"],
  source: ["source", "channel", "platform", "site"],
  author: ["author", "name", "customer", "reviewer", "customer name", "full name"],
  email: ["email", "e-mail", "email address", "customer email"],
  externalId: ["id", "review id", "response id", "external id", "external_id"],
};

const norm = (h: string) => h.toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();

/** Rating from "4", "4.5", "4/5", "8/10" or "★★★★", on a 1–5 scale; null when it isn't one. */
export function parseRating(v: string): number | null {
  const s = v.trim();
  if (!s) return null;
  const stars = s.match(/^[★⭐]+$/u);
  if (stars) return Math.min(5, [...s].length);
  const m = s.match(/^(\d+(?:[.,]\d+)?)\s*(?:\/\s*(\d+))?$/);
  if (!m) return null;
  const n = Number(m[1]!.replace(",", "."));
  const out = m[2] ? (n / Number(m[2])) * 5 : n;
  return Number.isFinite(out) && out >= 0 && out <= 5 ? Math.round(out * 10) / 10 : null;
}

/** ISO timestamp from an ISO date, ISO timestamp or day/month/year (UK order); null otherwise. */
export function parseDate(v: string): string | null {
  const s = v.trim();
  if (!s) return null;
  const dmy = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})(?:[ T](\d{1,2}):(\d{2}))?$/);
  if (dmy) {
    const [, d, m, y, hh, mm] = dmy;
    const t = Date.UTC(Number(y), Number(m) - 1, Number(d), Number(hh ?? 0), Number(mm ?? 0));
    const back = new Date(t);
    return back.getUTCDate() === Number(d) && back.getUTCMonth() === Number(m) - 1 ? back.toISOString() : null;
  }
  if (!/^\d{4}-\d{2}-\d{2}/.test(s)) return null;
  const t = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T00:00:00Z` : s);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

export type FeedbackCsv = { rows: FeedbackRow[]; errors: string[]; header: boolean };

/**
 * Feedback rows from CSV. With a header row, columns are found by name
 * (text/comment/review…, rating/stars, date, source, name, email, id). Without
 * one, a single column is the text, and two columns are text then rating.
 * Rows without text are reported; bad ratings and dates are reported and left empty.
 */
export function parseFeedbackCsv(input: string, maxRows = 5000): FeedbackCsv {
  const table = parseDelimited(input);
  const errors: string[] = [];
  if (!table.length) return { rows: [], errors: ["The file is empty."], header: false };
  const head = table[0]!.map(norm);
  const col: Partial<Record<keyof FeedbackRow, number>> = {};
  for (const k of Object.keys(ALIASES) as (keyof FeedbackRow)[]) {
    const i = head.findIndex((h) => ALIASES[k].includes(h));
    if (i >= 0) col[k] = i;
  }
  const header = col.text !== undefined;
  if (!header && head.length > 2 && Object.keys(col).length) {
    return { rows: [], errors: ["Couldn't find the feedback column. Name it text, comment, review or feedback."], header: true };
  }
  if (!header) {
    col.text = 0;
    if (head.length > 1) col.rating = 1;
  }
  const body = header ? table.slice(1) : table;
  if (body.length > maxRows) errors.push(`Only the first ${maxRows.toLocaleString("en-GB")} rows were read.`);
  const rows: FeedbackRow[] = [];
  body.slice(0, maxRows).forEach((r, i) => {
    const line = i + (header ? 2 : 1);
    const get = (k: keyof FeedbackRow) => (col[k] === undefined ? "" : (r[col[k]] ?? "").trim());
    const text = get("text");
    if (!text) {
      errors.push(`Row ${line}: no feedback text, skipped.`);
      return;
    }
    const rawRating = get("rating");
    const rating = parseRating(rawRating);
    if (rawRating && rating === null) errors.push(`Row ${line}: rating "${rawRating.slice(0, 20)}" isn't 1–5, left empty.`);
    const rawDate = get("createdAt");
    const createdAt = parseDate(rawDate);
    if (rawDate && createdAt === null) errors.push(`Row ${line}: date "${rawDate.slice(0, 30)}" not understood, used today.`);
    const email = get("email").toLowerCase();
    rows.push({
      text,
      rating,
      createdAt,
      source: get("source").toLowerCase() || null,
      author: get("author") || null,
      email: email.includes("@") ? email : null,
      externalId: get("externalId") || null,
    });
  });
  return { rows, errors, header };
}
