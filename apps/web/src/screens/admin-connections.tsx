"use client";
/** Admin → Connections: a switch for each kind of account teams can connect, and what to register at Google and Meta. */
import { useState } from "react";
import { call, refresh, useAct, useData } from "@/lib/call";
import { homeOf, NAME, type Provider } from "@/lib/connect";
import { plural, when } from "@/lib/format";
import { Card, Copy, Notice, Pad, Row, Switch, Tag, Waiting } from "@/ui/kit";

const PROVIDERS = Object.keys(NAME) as Provider[], HOMES = [{ id: "google", name: "Google" }, { id: "meta", name: "Meta" }] as const;
/** Enough to see what goes wrong. The cloud sends the newest 20 of all of them. */
const ERRORS = 5;

export function AdminConnections() {
  const { data, error: failed } = useData("connections.switches", {}, 30_000), { busy, error, act } = useAct(), [doing, setDoing] = useState("");
  if (!data) return failed ? <Notice text={failed.message} /> : <Waiting text="Loading connections" />;
  const turn = (provider: Provider, on: boolean) => {
    setDoing(`Switching ${NAME[provider]} ${on ? "on" : "off"}…`);
    void act(async () => { await call("connections.setSwitch", { provider, on }); refresh("connections.switches", "connections.on", "connections.list"); });
  };
  return (
    <>
      {data.fake && <Notice tone="amber" text="Pretend accounts are on. Never on the live site." />}
      <Card title="Redirect addresses" note="Google and Meta send people back to these after they say yes or no.">
        {HOMES.map(({ id, name }) => <Row key={id} title={<span className="break-all font-mono">{data.redirect[id]}</span>} note={`Paste this at ${name} as an authorised redirect address.`}><Copy text={data.redirect[id]} /></Row>)}
      </Card>
      <Card title="Keys" note="They are kept in the cloud’s settings and never shown here.">
        {HOMES.map(({ id, name }) => <Row key={id} title={`${name} keys: ${data.keys[id] ? "found" : "missing"}`} />)}
      </Card>
      <Card title="Accounts teams can connect" note="Switching one off hides it and stops its use. Accounts already connected stay until someone disconnects them.">
        {PROVIDERS.map((p) => {
          const keys = data.keys[homeOf(p) === "Meta" ? "meta" : "google"], errors = data.errors.filter((e) => e.provider === p).slice(0, ERRORS);
          return (
            <div key={p}>
              <Row title={NAME[p]} note={`${plural(data.live[p], "account")} connected${keys ? "" : data.on[p] ? ". Its keys are missing, so nobody can use it." : ". Add its keys to the cloud’s settings first."}`}><Switch label={`${NAME[p]} connections`} on={data.on[p]} disabled={busy || (!keys && !data.on[p])} onChange={(on) => turn(p, on)} /></Row>
              {errors.length > 0 && <div className="px-4 pb-3"><p className="mb-1.5 text-meta text-fg-2">Last errors</p><ul className="flex flex-col gap-1.5">{errors.map((e, n) => <li key={n} className="flex flex-wrap items-center gap-2.5 text-meta"><Tag tone="red" text={e.code || "unknown"} /><span className="tabular-nums text-fg-2">{when(e.at)}</span></li>)}</ul></div>}
            </div>
          );
        })}
        {busy && <Pad><Waiting text={doing} /></Pad>}
        {error && <Pad><Notice text={error} /></Pad>}
      </Card>
    </>
  );
}
