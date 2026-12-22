// Turns a finding into a task in GitHub, Linear or Jira. Off until climbOS staff turn it on for a person or a team.
import { cut } from "./cut";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery } from "./_generated/server";
import { limit, member, note } from "./access";
import { fail, HOUR, seal, unseal } from "./lib";
import { trackerKind } from "./schema";
import { fixesAllowed } from "./teams";

type Kind = Doc<"trackers">["kind"];
/** Where the tasks go. GitHub: repo. Linear: team. Jira: site, email, project and the kind of task. */
type Place = { repo?: string; team?: string; site?: string; email?: string; project?: string; type?: string };
const NAMES: Record<Kind, string> = { github: "GitHub", linear: "Linear", jira: "Jira" };

async function ask(kind: Kind, secret: string, place: Place, path: string, body?: object) {
  const at = kind === "github" ? `https://api.github.com${path}` : kind === "linear" ? "https://api.linear.app/graphql" : `https://${place.site}/rest/api/3${path}`;
  const authorization = kind === "github" ? `Bearer ${secret}` : kind === "linear" ? secret : `Basic ${btoa(`${place.email}:${secret}`)}`;
  const r = await fetch(at, {
    method: body ? "POST" : "GET", redirect: "error", body: body && JSON.stringify(body),
    headers: { authorization, "content-type": "application/json", accept: kind === "github" ? "application/vnd.github+json" : "application/json", "user-agent": "climbOS", ...(kind === "github" ? { "x-github-api-version": "2026-03-10" } : {}) },
  }).catch(() => null);
  if (!r) fail("offline", `${NAMES[kind]} couldn’t be reached. Try again in a minute.`);
  const data = (await r.json().catch(() => null)) as Record<string, unknown> | null;
  // Linear answers 200 with a list of errors.
  if (r.status === 401 || r.status === 403 || (kind === "linear" && data?.errors && r.status < 500 && !data.data)) fail("tracker", `${NAMES[kind]} doesn’t accept this token for that. Check it and its permissions.`);
  if (r.status === 404) fail("tracker", kind === "github" ? "GitHub can’t find that repository with this token." : `${NAMES[kind]} can’t find that project with this token.`);
  if (!r.ok || data?.errors) { console.error("tracker", kind, r.status); fail("tracker", `${NAMES[kind]} didn’t accept it. Check the connection in Settings.`); }
  return data ?? {};
}

export const gate = internalMutation({
  args: { token: v.string(), team: v.id("teams"), admin: v.boolean() },
  handler: async (ctx, args) => {
    const { team, user } = await member(ctx, args.token, args.team, args.admin ? "admin" : "member");
    if (!(await fixesAllowed(ctx, team))) fail("forbidden", "Sending fixes isn’t turned on for this team.");
    await limit(ctx, `fixes:${team._id}`, 200, HOUR);
    return user._id;
  },
});

/** Checks a token with the tracker and keeps it. For Linear with several teams, the first call answers with the teams to choose from. */
export const connect = internalAction({
  args: { token: v.string(), team: v.id("teams"), kind: trackerKind, secret: v.string(), repo: v.optional(v.string()), linearTeam: v.optional(v.string()), site: v.optional(v.string()), email: v.optional(v.string()), project: v.optional(v.string()) },
  handler: async (ctx, args): Promise<{ choose: { id: string; name: string }[] } | null> => {
    await ctx.runMutation(internal.fixes.gate, { token: args.token, team: args.team, admin: true });
    const { kind } = args, secret = args.secret.trim();
    if (!/^[\x21-\x7e]{10,500}$/.test(secret)) fail("invalid", "Paste the token on its own.");
    let place: Place = {}, label = "";
    if (kind === "github") {
      const repo = (args.repo ?? "").trim().replace(/^https?:\/\/(www\.)?github\.com\//i, "").replace(/(\.git)?\/?$/, "");
      if (!/^[\w.-]{1,100}\/[\w.-]{1,100}$/.test(repo)) fail("invalid", "Type the repository as owner/name.");
      const found = await ask(kind, secret, place, `/repos/${repo}`);
      if (found.has_issues === false) fail("tracker", "Issues are turned off in that repository.");
      place = { repo }; label = repo;
    } else if (kind === "linear") {
      const teams = ((await ask(kind, secret, place, "", { query: "query Teams { teams { nodes { id name } } }" })).data as { teams?: { nodes?: { id: string; name: string }[] } } | undefined)?.teams?.nodes ?? [];
      const chosen = args.linearTeam ? teams.find((t) => t.id === args.linearTeam) : teams.length === 1 ? teams[0] : undefined;
      if (!teams.length) fail("tracker", "This Linear key has no teams.");
      if (!chosen) return { choose: teams.slice(0, 100).map((t) => ({ id: t.id, name: t.name })) };
      place = { team: chosen.id }; label = chosen.name;
    } else {
      const site = (args.site ?? "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, ""), project = (args.project ?? "").trim().toUpperCase();
      if (!/^[a-z0-9][a-z0-9-]{0,62}\.atlassian\.net$/.test(site)) fail("invalid", "Type your Jira address, such as yourteam.atlassian.net.");
      if (!/^[A-Z][A-Z0-9_]{1,20}$/.test(project)) fail("invalid", "Type the project’s key, such as WEB.");
      place = { site, email: (args.email ?? "").trim(), project };
      const types = ((await ask(kind, secret, place, `/project/${project}`)).issueTypes ?? []) as { id: string; name: string; subtask?: boolean }[], usual = types.filter((t) => !t.subtask);
      const type = usual.find((t) => /^task$/i.test(t.name)) ?? usual.find((t) => /^bug$/i.test(t.name)) ?? usual[0];
      if (!type) fail("tracker", "That project has no kind of task to create.");
      place.type = type.id; label = `${project} on ${site}`;
    }
    await ctx.runMutation(internal.fixes.keep, { token: args.token, team: args.team, kind, label, place: JSON.stringify(place), secret });
    return null;
  },
});
export const keep = internalMutation({
  args: { token: v.string(), team: v.id("teams"), kind: trackerKind, label: v.string(), place: v.string(), secret: v.string() },
  handler: async (ctx, args) => {
    const { team, user } = await member(ctx, args.token, args.team, "admin"), all = await ctx.db.query("trackers").withIndex("by_team", (q) => q.eq("team", team._id)).take(20);
    const row = { kind: args.kind, label: cut(args.label, 200), place: args.place, sealed: await seal(args.secret, team._id), by: user._id, createdAt: Date.now() }, old = all.find((t) => t.kind === args.kind && t.label === row.label);
    if (!old && all.length >= 20) fail("invalid", "A team can connect 20 trackers.");
    if (old) await ctx.db.patch(old._id, row); else await ctx.db.insert("trackers", { team: team._id, ...row });
    await note(ctx, `Connected ${NAMES[args.kind]}: ${row.label}`, { team: team._id, user: user._id });
  },
});
export const disconnect = internalMutation({
  args: { token: v.string(), team: v.id("teams"), id: v.id("trackers") },
  handler: async (ctx, args) => {
    const { team, user } = await member(ctx, args.token, args.team, "admin"), t = await ctx.db.get(args.id);
    if (!t || t.team !== team._id) return;
    await ctx.db.delete(t._id);
    await note(ctx, `Disconnected ${NAMES[t.kind]}: ${t.label}`, { team: team._id, user: user._id });
  },
});

/** The tasks made from one test. */
export const of = internalQuery({
  args: { token: v.string(), team: v.id("teams"), uuid: v.string() },
  handler: async (ctx, args) => {
    const { team } = await member(ctx, args.token, args.team, "viewer"), run = await ctx.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", args.uuid)).unique();
    if (!run || run.team !== team._id) return [];
    return (await ctx.db.query("fixes").withIndex("by_run", (q) => q.eq("run", run._id)).take(500)).filter((f) => f.url).map((f) => ({ finding: f.finding, tracker: f.tracker as string, kind: f.kind, name: f.name, url: f.url }));
  },
});

/** Takes the place of one task before it is made, so two clicks make one task. */
export const begin = internalMutation({
  args: { token: v.string(), team: v.id("teams"), uuid: v.string(), finding: v.string(), tracker: v.id("trackers") },
  handler: async (ctx, args) => {
    const { team, user } = await member(ctx, args.token, args.team), run = await ctx.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", args.uuid)).unique(), t = await ctx.db.get(args.tracker);
    if (!run || run.team !== team._id || run.deletedAt || !/^F\d{1,3}$/.test(args.finding)) fail("not_found", "That finding doesn’t exist.");
    if (!t || t.team !== team._id) fail("not_found", "That tracker isn’t connected any more.");
    const old = (await ctx.db.query("fixes").withIndex("by_run", (q) => q.eq("run", run._id).eq("finding", args.finding)).take(50)).find((f) => f.tracker === t._id);
    if (old?.url) return { made: { name: old.name, url: old.url } };
    if (old && old.at > Date.now() - HOUR / 60) fail("slow_down", "That task is being made.");
    const row = { run: run._id, finding: args.finding, tracker: t._id, kind: t.kind, name: "", url: "", by: user._id, at: Date.now() };
    if (old) await ctx.db.patch(old._id, row);
    return { id: old ? old._id : await ctx.db.insert("fixes", row), kind: t.kind, place: t.place, secret: await unseal(t.sealed, team._id) };
  },
});
export const made = internalMutation({
  args: { id: v.id("fixes"), task: v.union(v.object({ name: v.string(), url: v.string() }), v.null()) },
  handler: async (ctx, { id, task }) => { if (!(await ctx.db.get(id))) return; if (task) await ctx.db.patch(id, task); else await ctx.db.delete(id); },
});

/** `paragraphs` become Jira's own format; the others take Markdown. */
export const send = internalAction({
  args: { token: v.string(), team: v.id("teams"), uuid: v.string(), finding: v.string(), tracker: v.id("trackers"), title: v.string(), markdown: v.string() },
  handler: async (ctx, { title, markdown, ...args }): Promise<{ name: string; url: string }> => {
    await ctx.runMutation(internal.fixes.gate, { token: args.token, team: args.team, admin: false });
    const b: { made: { name: string; url: string } } | { id: Id<"fixes">; kind: Kind; place: string; secret: string } = await ctx.runMutation(internal.fixes.begin, args);
    if ("made" in b) return b.made;
    const place = JSON.parse(b.place) as Place;
    let task: { name: string; url: string } | null = null;
    try {
      if (b.kind === "github") {
        const r = await ask(b.kind, b.secret, place, `/repos/${place.repo}/issues`, { title, body: markdown });
        task = { name: `#${String(r.number)}`, url: String(r.html_url) };
      } else if (b.kind === "linear") {
        const r = await ask(b.kind, b.secret, place, "", { query: "mutation IssueCreate($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { id identifier url } } }", variables: { input: { title, description: markdown, teamId: place.team } } });
        const issue = (r.data as { issueCreate?: { issue?: { identifier: string; url: string } } } | undefined)?.issueCreate?.issue;
        task = issue ? { name: issue.identifier, url: issue.url } : null;
      } else {
        const r = await ask(b.kind, b.secret, place, "/issue", { fields: { project: { key: place.project }, issuetype: { id: place.type }, summary: title, description: { type: "doc", version: 1, content: markdown.split(/\n{2,}/).map(block) } } });
        task = { name: String(r.key), url: `https://${place.site}/browse/${String(r.key)}` };
      }
      if (!task || !/^https:\/\//.test(task.url)) { task = null; fail("tracker", `${NAMES[b.kind]} didn’t answer with a task. Look there before you try again.`); }
      return task;
    } finally { await ctx.runMutation(internal.fixes.made, { id: b.id, task }); }
  },
});
const words = (text: string) => ({ type: "text", text: text.replace(/\*\*/g, "") || " " });
/** One block of our own Markdown: a heading, a list or a paragraph. */
function block(text: string) {
  const heading = /^#+ (.*)$/.exec(text);
  if (heading) return { type: "heading", attrs: { level: 3 }, content: [words(heading[1]!)] };
  const lines = text.split("\n");
  if (lines.every((l) => l.startsWith("- "))) return { type: "bulletList", content: lines.map((l) => ({ type: "listItem", content: [{ type: "paragraph", content: [words(l.slice(2))] }] })) };
  return { type: "paragraph", content: [words(text)] };
}
