"use client";
// Settings > Account: which emails this person gets about their tests and their teams' sites.
import { call, refresh, useAct, useData } from "@/lib/call";
import { Card, Notice, Row, Switch } from "@/ui/kit";

export function DigestCard() {
  const ready = useData("ready.of", {}).data, digest = useData("digest.of", {}).data, { busy, error, act } = useAct();
  return (
    <Card title="Emails">
      <Row title="Your tests" note="When a test you started is ready, or pauses and needs you.">
        <Switch label="Your tests" disabled={busy || !ready} on={ready?.on ?? true} onChange={(on) => void act(async () => { await call("ready.set", { on }); refresh("ready.of"); })} />
      </Row>
      <Row title="Weekly digest" note="Each Monday: grades that moved, new problems and fixed ones, for every team you’re in. Nothing comes after a quiet week.">
        <Switch label="Weekly digest" disabled={busy || !digest} on={digest?.on ?? true} onChange={(on) => void act(async () => { await call("digest.set", { on }); refresh("digest.of"); })} />
      </Row>
      {error && <div className="px-4 pb-3"><Notice text={error} /></div>}
    </Card>
  );
}
