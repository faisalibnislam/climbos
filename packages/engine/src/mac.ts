// What the Mac app runs in JavaScriptCore, so there is one report and not two. `pnpm --filter @climbos/engine bundle` writes it into ClimbOSKit.
import { chooseFace, lookOf, withFaces, type Look } from "./faces.ts";
import { overviewPage } from "./figures.ts";
import { reportHtml, type ReportOptions } from "./report.ts";
import type { Persona, Run, Visit } from "./types.ts";

// JavaScriptCore on its own has no URL. The report only asks for host names.
const g = globalThis as unknown as { URL?: unknown; climbOSReport: unknown };
g.URL ??= class { hostname: string; constructor(url: string) { this.hostname = /^[a-z]+:\/\/(?:[^/?#@]*@)?(\[[^\]]*\]|[^/?#:]*)/i.exec(url)?.[1]?.toLowerCase() ?? ""; } };
g.climbOSReport = {
  page: (run: string, options: string, picture: (name: string, use: string) => string, face: (id: string) => string) => reportHtml(JSON.parse(run) as Run, { ...(JSON.parse(options) as ReportOptions), picture: (name: string, use: string, _?: Visit) => picture(name, use), face: (id: string) => face(id) }),
  overview: (run: string, face: (id: string) => string, picture?: (name: string, use: string) => string) => overviewPage(JSON.parse(run) as Run, (id) => face(id), (name) => picture?.(name, "map") || undefined),
  faces: (people: string, looks: string) => JSON.stringify(withFaces(JSON.parse(people) as Persona[], JSON.parse(looks) as Look[])),
  face: (person: string, others: string, like: string, skip: number) => chooseFace(JSON.parse(person) as Persona, JSON.parse(others) as string[], like ? lookOf(like) : undefined, skip),
};
