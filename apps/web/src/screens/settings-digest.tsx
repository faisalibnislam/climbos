"use client";
// Settings > Account: whether this person gets the Monday email about their teams' sites.
import { call, refresh, useAct, useData } from "@/lib/call";
import { Card, Notice, Row, Switch } from "@/ui/kit";

export function DigestCard() {
  const { data } = useData("digest.of", {}), { busy, error, act } = useAct();
  return (
    <Card title="Emails">
      <Row title="Weekly digest" note="Each Monday: grades that moved, new problems and fixed ones, for every team you’re in. Nothing comes after a quiet week.">
        <Switch label="Weekly digest" disabled={busy || !data} on={data?.on ?? true} onChange={(on) => void act(async () => { await call("digest.set", { on }); refresh("digest.of"); })} />
      </Row>
      {error && <div className="px-4 pb-3"><Notice text={error} /></div>}
    </Card>
  );
}
