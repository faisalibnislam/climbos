"use client";
import type { SubjectType } from "@climbos/engine";
import { LEAST_RESULTS } from "@climbos/cloud/agreement";
import { useData } from "@/lib/call";
import { measureName, typesName, type Measure } from "@/lib/measures";
import { Card, Notice, Pad, Row, Waiting } from "@/ui/kit";
import type { TeamId } from "./app";

/** Of the team's tests with real results, how often the one that did better with simulated people also did better for real. */
export function AgreementCard({ team }: { team: TeamId }) {
  const { data: types, error } = useData("outcomes.byType", { team }), { data: score, error: lost } = useData("outcomes.score", { team }), failed = error ?? lost;
  // Enough results, but no two tests that differ in both.
  const compared = types?.filter((t) => t.pairs > 0) ?? [];
  return (
    <Card title="How often climbOS pointed the same way" note="Counts how often the test that did better with simulated people also did better for real, across all your team’s tests. Two tests make a pair when both their real results and their simulated shares differ. This isn’t a forecast.">
      {failed ? <Pad><Notice text={failed.message} /></Pad> : !types || score === undefined ? <Pad><Waiting text="Counting your real results" /></Pad> : <>
        {compared.map((t) => <Row key={`${t.subject} ${t.measure}`} title={`${typesName(t.subject)}, ${measureName(t.measure as Measure, t.subject as SubjectType).toLowerCase()}`} note={<span className="tabular-nums">{t.agreed} of {t.pairs} pairs of tests, from {t.results} tests with real results</span>} />)}
        {score && <Row title="Which side won" note={<span className="tabular-nums">{score.agreed} of {score.pairs} comparisons</span>} />}
        {!compared.length && !score && <Row title={types.length ? `Nothing to compare yet. This needs ${LEAST_RESULTS} newer tests of one type whose results differ.` : `Add real results to ${LEAST_RESULTS} tests of one type to see this.`} />}
      </>}
    </Card>
  );
}
