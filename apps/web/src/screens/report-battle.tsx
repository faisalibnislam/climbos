"use client";
// What a Competitor battle adds around the engine's own drawing: the switch that hides competitors' names on a shared link, and a buyer's choice beside their steps.
import { namesOf, title, type Run, type Visit } from "@climbos/engine";
import { call, refresh, useAct } from "@/lib/call";
import { Notice, Row, Switch } from "@/ui/kit";
import { useApp } from "./app";

/** In the Share sheet of a battle. Saved at once. */
export function HideNames({ uuid, on }: { uuid: string; on: boolean }) {
  const { team } = useApp(), { busy, error, act } = useAct();
  return (
    <div className="flex flex-col gap-2">
      <Row title="Hide competitors’ names" note={busy ? "Saving…" : "They become “Competitor A”, in quotes too, and no picture of them is shown."}><Switch label="Hide competitors’ names" disabled={busy} on={on} onChange={(hide) => void act(async () => { await call("shares.setNames", { team, uuid, hide }); refresh("shares.of"); })} /></Row>
      {error && <Notice text={error} />}
    </div>
  );
}
/** Whom a buyer chose, in a few words. Null in any other test, or before they chose. */
export function choseSaid(run: Pick<Run, "setup"> | undefined, v: Visit): string | null {
  const { battle } = run?.setup ?? {};
  return !battle || !v.chose ? null : v.chose.site ? `Chose ${namesOf(battle.sites).get(v.chose.site) ?? "another one"}` : "Chose nothing";
}
/** What a buyer said when the search was over, for the list under their steps. */
export function battleAnswers(run: Run, v: Visit): [string, string][] {
  const { sites } = run.setup.battle!, c = v.chose, a = v.interview!, call = (id: string) => namesOf(sites).get(id) ?? id;
  return [["Chose", c?.site ? call(c.site) : "Nothing"], ["Why", c?.why ?? ""], ["Came close", c?.almost ? call(c.almost) : ""], ["Better elsewhere", c?.better?.map((b) => `${call(b.site)}: ${b.what.replace(/\.$/, "")}`).join("; ") ?? ""], ["Would go ahead", title("intent", a.intent)], ["Best", a.best], ["Worst", a.worst], ["Trust", a.trust_reason], ["Confusing words", a.confusing_words.join(", ")], ["Would change", a.one_change]];
}
