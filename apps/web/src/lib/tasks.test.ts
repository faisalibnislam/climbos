// Tasks and logged calls (lib/tasks.ts and the person timeline in lib/person-history.ts): the groups My tasks
// shows, the snooze choices, the logged call's shape, and tasks and calls on the person's timeline (a meeting
// they only attended included, the older "Outreach task" line replaced by the task).
import { describe, expect, it } from "vitest";
import { buildPersonTimeline, type ActivityRow } from "./person-history";
import { durationText, fromLocalInput, groupTasks, localInput, outcomeLabel, snoozeChoices, taskAbout, taskGroup, toInteraction, type TaskRow } from "./tasks";

const task = (o: Partial<TaskRow>): TaskRow => ({
  id: o.id ?? "t1",
  title: "Call back",
  notes: null,
  due_at: null,
  status: "open",
  assignee: null,
  created_by: null,
  created_at: "2026-12-01T09:00:00.000Z",
  done_at: null,
  source: "manual",
  details: {},
  contact_id: null,
  company_id: null,
  deal_id: null,
  opportunity_id: null,
  ...o,
});

describe("taskGroup and groupTasks", () => {
  // A Wednesday, 10:00 local time.
  const now = new Date(2026, 11, 2, 10, 0);
  const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m).toISOString();

  it("puts each task in Overdue, Today, Upcoming, No due date or Done", () => {
    expect(taskGroup({ status: "open", due_at: at(2, 9, 30) }, now)).toBe("overdue");
    expect(taskGroup({ status: "open", due_at: at(1, 18) }, now)).toBe("overdue");
    expect(taskGroup({ status: "open", due_at: at(2, 17) }, now)).toBe("today");
    expect(taskGroup({ status: "open", due_at: at(3, 0, 1) }, now)).toBe("upcoming");
    expect(taskGroup({ status: "open", due_at: null }, now)).toBe("someday");
    expect(taskGroup({ status: "done", due_at: at(1, 9) }, now)).toBe("done");
  });

  it("orders soonest first, and done newest first", () => {
    const g = groupTasks(
      [
        task({ id: "late", due_at: at(9, 9) }),
        task({ id: "soon", due_at: at(4, 9) }),
        task({ id: "old", due_at: at(1, 9) }),
        task({ id: "older", due_at: at(1, 8) }),
        task({ id: "d1", status: "done", done_at: "2026-12-01T10:00:00Z" }),
        task({ id: "d2", status: "done", done_at: "2026-12-02T08:00:00Z" }),
      ],
      now,
    );
    expect(g.overdue.map((t) => t.id)).toEqual(["older", "old"]);
    expect(g.upcoming.map((t) => t.id)).toEqual(["soon", "late"]);
    expect(g.done.map((t) => t.id)).toEqual(["d2", "d1"]);
  });
});

describe("snoozeChoices", () => {
  it("offers an hour from now, tomorrow at 9 and next Monday at 9", () => {
    const now = new Date(2026, 11, 2, 10, 15); // Wednesday
    const [hour, tomorrow, monday] = snoozeChoices(now);
    expect(hour!.at.getTime() - now.getTime()).toBe(3_600_000);
    expect([tomorrow!.at.getDate(), tomorrow!.at.getHours(), tomorrow!.at.getMinutes()]).toEqual([3, 9, 0]);
    expect([monday!.at.getDay(), monday!.at.getDate(), monday!.at.getHours()]).toEqual([1, 7, 9]);
    // On a Monday, "next Monday" is a week on.
    expect(snoozeChoices(new Date(2026, 11, 7, 8))[2]!.at.getDate()).toBe(14);
  });
});

describe("dates, names and logged calls", () => {
  it("round-trips the date-and-time field's local value", () => {
    const d = new Date(2026, 11, 2, 14, 5);
    expect(localInput(d)).toBe("2026-12-02T14:05");
    expect(fromLocalInput("2026-12-02T14:05")).toBe(d.toISOString());
    expect(fromLocalInput("")).toBeNull();
    expect(localInput(null)).toBe("");
  });

  it("names what a task is about", () => {
    expect(taskAbout(task({ contacts: { full_name: " ", email: "ana@acme.test" }, companies: { name: "Acme" }, deals: { title: "Rollout" } }))).toEqual(["ana@acme.test", "Acme", "Rollout"]);
  });

  it("reads a logged call from its activity, and words its outcome and length", () => {
    const a: ActivityRow = { id: 7, kind: "call", title: "Call with Ana Lee: no answer", details: { outcome: "no_answer", duration_min: 95, notes: "Try Friday", attendees: ["p1", 3], follow_up_task_id: "t9" }, actor_id: "u1", created_at: "2026-12-01T09:00:00Z", edited_at: null };
    expect(toInteraction(a)).toEqual({ id: 7, kind: "call", at: a.created_at, title: a.title, outcome: "no_answer", durationMin: 95, notes: "Try Friday", attendees: ["p1"], who: "u1", editedAt: null, followUpTaskId: "t9" });
    expect(toInteraction({ ...a, kind: "note" })).toBeNull();
    expect(outcomeLabel("call", "left_voicemail")).toBe("Left a voicemail");
    expect(outcomeLabel("meeting", "no_show")).toBe("No-show");
    expect(durationText(95)).toBe("1 h 35 min");
    expect(durationText(60)).toBe("1 h");
    expect(durationText(5)).toBe("5 min");
    expect(durationText(null)).toBeNull();
  });
});

describe("the person timeline", () => {
  it("shows calls, meetings and tasks, and the task instead of its older activity line", () => {
    const entries = buildPersonTimeline({
      activities: [
        { id: 1, kind: "meeting", title: "Meeting with Ben Ode and 1 other: held", details: { outcome: "held", attendees: ["ben", "ana"] }, actor_id: "u1", created_at: "2026-12-01T10:00:00Z" },
        { id: 2, kind: "task", title: "Outreach task: Call about the ERP", details: { task_id: "t1" }, actor_id: "u1", created_at: "2026-11-30T10:00:00Z" },
        { id: 3, kind: "note", title: "Likes Fridays", details: {}, actor_id: "u1", created_at: "2026-11-29T10:00:00Z" },
      ],
      enrichment: [],
      consents: [],
      sent: [],
      replies: [],
      tasks: [task({ id: "t1", created_at: "2026-11-30T10:00:00Z" }), task({ id: "t2", status: "done", created_at: "2026-11-01T10:00:00Z", done_at: "2026-12-02T10:00:00Z" })],
    });
    expect(entries.map((e) => [e.type, e.at])).toEqual([
      ["task", "2026-12-02T10:00:00Z"],
      ["interaction", "2026-12-01T10:00:00Z"],
      ["task", "2026-11-30T10:00:00Z"],
      ["note", "2026-11-29T10:00:00Z"],
    ]);
  });
});
