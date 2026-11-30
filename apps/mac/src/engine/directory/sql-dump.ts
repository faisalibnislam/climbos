// A streaming reader for SQL dump files (docs/Plan.md 10.14): pg_dump's plain
// format (CREATE TABLE, COPY ... FROM stdin blocks and INSERT statements) and
// mysqldump/MariaDB dumps (INSERT INTO `t` VALUES (...),(...);). It turns them
// into table names, column names and rows of text. Nothing in the file is ever
// executed: statements are only read for their data.

export type DumpTable = { name: string; columns: string[] };

export type DumpEvents = {
  /** A table's columns, from its CREATE TABLE, COPY or INSERT column list. */
  onTable?: (t: DumpTable) => void;
  /** One row of a table, values as text (null for SQL NULL), in the order of `columns`. */
  onRow: (table: string, values: (string | null)[], columns: string[]) => void;
};

/** "public"."People" / `db`.`people` / people -> public.People, db.people, people. */
export function tableName(raw: string): string {
  return raw
    .trim()
    .split(".")
    .map((p) => p.trim().replace(/^["`[]|["`\]]$/g, ""))
    .join(".");
}

function columnList(raw: string): string[] {
  return raw
    .split(",")
    .map((c) => c.trim().replace(/^["`[]|["`\]]$/g, ""))
    .filter(Boolean);
}

/** COPY text format: \N is null; backslash escapes. */
export function copyValue(v: string): string | null {
  if (v === "\\N") return null;
  if (!v.includes("\\")) return v;
  return v.replace(/\\(x[0-9a-fA-F]{1,2}|[0-7]{1,3}|.)/g, (_, e: string) => {
    if (e[0] === "x") return String.fromCharCode(parseInt(e.slice(1), 16));
    if (/^[0-7]/.test(e)) return String.fromCharCode(parseInt(e, 8));
    return ({ b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v" } as Record<string, string>)[e] ?? e;
  });
}

const CONSTRAINT = /^(constraint|primary|unique|key|index|foreign|check|fulltext|spatial|exclude|period|like)\b/i;

type Mode =
  | { kind: "line" }
  | { kind: "copy"; table: string; columns: string[] }
  | { kind: "create"; text: string }
  | { kind: "insert" };

/**
 * Feed it text with push() (any piece size) and finish with end(). Rows come
 * out through onRow as they are read, so memory stays flat whatever the file's size.
 */
export class SqlDumpReader {
  private mode: Mode = { kind: "line" };
  private line = "";
  private mysql = false;
  private dollar: string | null = null;
  readonly tables = new Map<string, string[]>();
  // INSERT state.
  private ins = { head: "", table: "", columns: [] as string[], phase: "head" as "head" | "between" | "tuple" | "done", values: [] as (string | null)[], cur: "", quoted: false, inStr: false, esc: false, backslash: false, depth: 0, sawValue: false };

  constructor(private readonly ev: DumpEvents) {}

  push(text: string): void {
    let i = 0;
    while (i < text.length) {
      if (this.mode.kind === "insert") {
        i = this.insertChars(text, i);
        continue;
      }
      const nl = text.indexOf("\n", i);
      if (nl < 0) {
        this.line += text.slice(i);
        return;
      }
      const line = this.line + text.slice(i, nl);
      this.line = "";
      i = nl + 1;
      const rest = this.handleLine(line.endsWith("\r") ? line.slice(0, -1) : line);
      if (rest !== null) {
        // An INSERT starts on this line: read it character by character from its start.
        this.startInsert();
        this.insertChars(rest + "\n", 0);
      }
    }
  }

  end(): void {
    if (this.mode.kind === "insert") this.insertChars("\n", 0);
    else if (this.line) {
      const rest = this.handleLine(this.line);
      this.line = "";
      if (rest !== null) {
        this.startInsert();
        this.insertChars(rest, 0);
      }
    }
  }

  /** Handles one whole line; returns the line back when it begins an INSERT. */
  private handleLine(line: string): string | null {
    const m = this.mode;
    if (m.kind === "copy") {
      if (line === "\\.") {
        this.mode = { kind: "line" };
        return null;
      }
      const values = line.split("\t").map(copyValue);
      this.ev.onRow(m.table, values, m.columns);
      return null;
    }
    if (m.kind === "create") {
      m.text += `\n${line}`;
      if (/\)\s*[^)]*;\s*$/.test(line) || /^\s*\)\s*;?\s*$/.test(line)) {
        this.finishCreate(m.text);
        this.mode = { kind: "line" };
      }
      return null;
    }
    // Inside a function body ($$ ... $$) nothing is data.
    if (this.dollar) {
      if (line.includes(this.dollar)) this.dollar = null;
      return null;
    }
    if (/^--\s*(MySQL|MariaDB) dump/i.test(line) || line.startsWith("/*!40")) this.mysql = true;
    const dollar = /(\$[A-Za-z_]*\$)/.exec(line);
    if (dollar && !/^\s*(INSERT|COPY)\b/i.test(line)) {
      const tag = dollar[1]!;
      if (line.split(tag).length % 2 === 0) this.dollar = tag;
      return null;
    }
    const copy = /^COPY\s+((?:"[^"]+"|[^\s(])+)\s*(?:\(([^)]*)\))?\s+FROM\s+stdin/i.exec(line);
    if (copy) {
      const table = tableName(copy[1]!);
      const columns = copy[2] ? columnList(copy[2]) : (this.tables.get(table) ?? []);
      this.noteTable(table, columns);
      this.mode = { kind: "copy", table, columns };
      return null;
    }
    if (/^CREATE\s+(?:UNLOGGED\s+|TEMPORARY\s+|TEMP\s+)?TABLE\b/i.test(line)) {
      if (/;\s*$/.test(line)) this.finishCreate(line);
      else this.mode = { kind: "create", text: line };
      return null;
    }
    if (/^(INSERT|REPLACE)\s+(?:IGNORE\s+)?INTO\b/i.test(line)) return line;
    return null;
  }

  private finishCreate(text: string): void {
    const head = /^CREATE\s+(?:UNLOGGED\s+|TEMPORARY\s+|TEMP\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?((?:"[^"]+"|`[^`]+`|[^\s(])+)\s*\(/i.exec(text);
    if (!head) return;
    const body = text.slice(head[0].length);
    const columns: string[] = [];
    let depth = 0;
    let cur = "";
    const flush = () => {
      const t = cur.trim();
      cur = "";
      if (!t || CONSTRAINT.test(t)) return;
      const name = /^("[^"]+"|`[^`]+`|\[[^\]]+\]|[^\s]+)/.exec(t)?.[1];
      if (name) columns.push(name.replace(/^["`[]|["`\]]$/g, ""));
    };
    for (const ch of body) {
      if (ch === "(") depth++;
      if (ch === ")") {
        if (depth === 0) {
          flush();
          break;
        }
        depth--;
      }
      if (ch === "," && depth === 0) flush();
      else cur += ch;
    }
    this.noteTable(tableName(head[1]!), columns);
  }

  private noteTable(name: string, columns: string[]): void {
    const had = this.tables.get(name);
    if (had && had.length >= columns.length) return;
    this.tables.set(name, columns);
    this.ev.onTable?.({ name, columns });
  }

  private startInsert(): void {
    this.mode = { kind: "insert" };
    this.ins = { head: "", table: "", columns: [], phase: "head", values: [], cur: "", quoted: false, inStr: false, esc: false, backslash: false, depth: 0, sawValue: false };
  }

  /** Reads an INSERT statement's characters from `i`; returns where it stopped (the statement's end, or the text's). */
  private insertChars(text: string, i: number): number {
    const s = this.ins;
    for (; i < text.length; i++) {
      const ch = text[i]!;
      if (s.phase === "head") {
        s.head += ch;
        const m = /^(?:INSERT|REPLACE)\s+(?:IGNORE\s+)?INTO\s+((?:"[^"]+"|`[^`]+`|[^\s(])+)\s*(?:\(([^)]*)\))?\s*VALUES\s*$/i.exec(s.head);
        if (m) {
          s.table = tableName(m[1]!);
          s.columns = m[2] ? columnList(m[2]) : (this.tables.get(s.table) ?? []);
          this.noteTable(s.table, s.columns);
          s.phase = "between";
        } else if (s.head.length > 100_000 || ch === ";") {
          // Not an INSERT ... VALUES we understand (INSERT ... SELECT): skip the statement.
          this.mode = { kind: "line" };
          return i + 1;
        }
        continue;
      }
      if (s.phase === "between") {
        if (ch === "(") {
          s.phase = "tuple";
          s.values = [];
          s.cur = "";
          s.quoted = false;
          s.sawValue = false;
          s.depth = 0;
        } else if (ch === ";") {
          this.mode = { kind: "line" };
          return i + 1;
        }
        continue;
      }
      // Inside a tuple.
      if (s.inStr) {
        if (s.esc) {
          s.cur += ({ n: "\n", r: "\r", t: "\t", "0": "\0", b: "\b", Z: "\x1a" } as Record<string, string>)[ch] ?? ch;
          s.esc = false;
        } else if (ch === "\\" && s.backslash) s.esc = true;
        else if (ch === "'") {
          if (text[i + 1] === "'") {
            s.cur += "'";
            i++;
          } else if (i + 1 >= text.length) {
            // A quote at the end of a piece: can't tell yet whether it's doubled. Keep it pending.
            s.inStr = false;
            s.cur += "\u0000PENDINGQUOTE";
          } else s.inStr = false;
        } else s.cur += ch;
        continue;
      }
      if (s.cur.endsWith("\u0000PENDINGQUOTE")) {
        s.cur = s.cur.slice(0, -"\u0000PENDINGQUOTE".length);
        if (ch === "'") {
          s.cur += "'";
          s.inStr = true;
          continue;
        }
      }
      if (ch === "'") {
        s.inStr = true;
        s.quoted = true;
        s.sawValue = true;
        // MySQL dumps escape with backslashes; Postgres only inside E'...' strings.
        s.backslash = this.mysql || /(^|[^A-Za-z0-9_])E\s*$/i.test(s.cur);
        if (!this.mysql && s.backslash) s.cur = s.cur.replace(/E\s*$/i, "");
        continue;
      }
      if (ch === "(") {
        s.depth++;
        s.cur += ch;
        continue;
      }
      if ((ch === "," || ch === ")") && s.depth === 0) {
        s.values.push(this.value(s.cur, s.quoted));
        s.cur = "";
        s.quoted = false;
        if (ch === ")") {
          this.ev.onRow(s.table, s.values, s.columns);
          s.phase = "between";
        }
        continue;
      }
      if (ch === ")") s.depth--;
      s.cur += ch;
    }
    return i;
  }

  private value(raw: string, quoted: boolean): string | null {
    if (quoted) {
      // _binary 'x', N'x', casts like 'x'::text: keep the string itself.
      return raw.replace(/^\s*(?:_[a-z0-9]+|N)?\s*/i, "").replace(/::[\w\s".[\]]+$/, "");
    }
    const t = raw.trim();
    if (!t || /^null$/i.test(t)) return null;
    return t.replace(/::[\w\s".[\]]+$/, "");
  }
}

/** A quick look at a dump: "pg" when it reads like pg_dump, "mysql" for mysqldump/MariaDB, null when it isn't SQL. */
export function looksLikeDump(head: string): "pg" | "mysql" | null {
  if (/^--\s*(MySQL|MariaDB) dump/im.test(head) || /^\/\*!40\d{3}/m.test(head)) return "mysql";
  if (/^--\s*PostgreSQL database dump/im.test(head)) return "pg";
  if (/^(CREATE\s+TABLE|INSERT\s+INTO|COPY\s+\S+.*FROM\s+stdin;)/im.test(head)) return "pg";
  return null;
}
