"use client";
// "Test again" on a project's page: New test opens with what was tested last, whatever it was, already filled in.
import { useRouter } from "next/navigation";
import type { Run } from "@climbos/engine";
import { call, Problem, useAct } from "@/lib/call";
import type { Test } from "@/lib/test-name";
import { draft, useApp } from "./app";

/** The test to repeat: the newest that finished, else the newest. The check of a single problem isn't one, unless there is nothing else. A test with several audiences is all of its parts, in the order they were chosen. */
export function toRepeat(tests: Test[]): Test[] {
  const own = tests.filter((t) => !t.retest), last = own.find((t) => t.status === "finished") ?? own[0] ?? tests[0];
  if (!last) return [];
  const parts = last.study ? tests.filter((t) => t.study === last.study && t.audienceSet) : [];
  return parts.length > 1 ? parts.reverse() : [last];
}

export function useTestAgain() {
  const { team } = useApp(), router = useRouter(), { busy, error, act } = useAct();
  const testAgain = (tests: Test[]) => void act(async () => {
    const list = toRepeat(tests), study = list.length > 1;
    // What fills New test in is most of that page's code, so it comes when it is asked for. No visit is needed, only what was tested and how.
    const [types, studies, ...read] = await Promise.all([import("./new-test-types"), study ? import("./study") : null, ...list.map((t) => call("runs.get", { team, uuid: t.uuid, since: Date.now() + 86_400_000 }))])
      .catch((e: unknown) => { throw e instanceof Problem ? e : new Problem("offline", "The last test can’t be opened. Check your connection, then try again."); });
    const parts = read.map((info, n) => ({ info, set: list[n]!.audienceSet ?? "", uuid: info.uuid, setup: (JSON.parse(info.body) as Run).setup })), first = parts[0]!;
    draft.now = studies ? studies.studyAgain({ host: first.info.host, audiences: parts }, parts) : types.againDraft({ setup: first.setup }, first.info);
    router.push("/app/new");
  });
  return { testAgain, busy, error };
}
