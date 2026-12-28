"use client";
// Admin > Models and jobs: which model does what, what each costs, and which agreed most often with real results.
import { models } from "@climbos/engine";
import { call, refresh, useAct, useData, type Answer } from "@/lib/call";
import { bestModels, typesName } from "@/lib/measures";
import { Card, cx, Notice, Pad, Row, Waiting } from "@/ui/kit";
import { OWNER_ONLY } from "./admin-keys";
import { useApp } from "./app";
import { ModelJobs, ModelPrices } from "./models";

export function Models({ spent }: { spent?: NonNullable<Answer<"admin.overview">["money"]>["jobs"] }) {
  const owner = useApp().me.platformOwner, { data: use } = useData("models.get", {}), { data: figures } = useData("models.figures", use ? { use } : null), { busy, error, act } = useAct();
  return (
    <>
      {error && <Notice text={error} />}
      {use && <ModelJobs use={use} disabled={busy || !owner} costs={figures?.costs} amounts={figures ?? null} visitors={10} spent={spent ?? {}} note={owner ? "For every team that doesn’t choose its own. New tests use a change at once." : OWNER_ONLY} onChange={(next) => void act(async () => { await call("models.set", { use: next }); refresh("models.get", "teams.get"); })} />}
      {figures && <ModelPrices prices={figures.models} />}
    </>
  );
}
/** Which model's simulated people agreed most often with real results, by type. Staff only: teams see their own counts, never the model. */
export function ModelAgreement() {
  const { me } = useApp(), { data, error } = useData("outcomes.models", me.staff ? {} : null), none = "Not enough real results yet.";
  if (!me.staff) return null;
  const best = data && bestModels(data), title = (id: string) => models.find((m) => m.id === id)?.title ?? id;
  return (
    <Card title="Which model agreed most often" note="Counts how often the test that did better with simulated people also did better for real, over every team. This isn’t a forecast.">
      {error ? <Pad><Notice text={error.message} /></Pad> : !best ? <Pad><Waiting text="Counting real results" /></Pad> : best.length ? best.map(({ subject, best: b, most: m }) => <Row key={subject} title={typesName(subject)}><span className={cx("tabular-nums", !b && "text-fg-2")}>{b ? `${title(b.model)}, ${b.agreed} of ${b.pairs} pairs` : m ? `${title(m.model)}, ${m.agreed} of ${m.pairs} pairs, too few pairs to compare models` : none}</span></Row>) : <Row title={none} />}
    </Card>
  );
}
