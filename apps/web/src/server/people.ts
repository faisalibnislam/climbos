// Writes visitors for an audience. The runner's gateway makes the call, so it is charged like any other.
import "server-only";
import { randomUUID } from "node:crypto";
import { Analyst, ClaudeError, StreamReader, type Brain } from "@climbos/engine";
import { CloudError, env } from "./cloud";

export function gateway(token: string, team: string): Brain {
  return {
    async send(request, signal) {
      const response = await fetch(`${env("RUNNER_URL")}/v1/messages`, {
        method: "POST", signal, body: JSON.stringify(request), headers: { authorization: `Bearer ${token}`, "x-climbos-team": team, "content-type": "application/json" },
      }).catch((e: unknown) => { if (signal.aborted) throw e; throw new CloudError("offline", "climbOS couldn’t be reached. Try again in a minute."); });
      if (!response.ok || !response.body) {
        const e = ((await response.json().catch(() => null)) as { error?: { code: string; message: string } } | null)?.error;
        throw new CloudError(e?.code ?? "server", e?.message ?? "climbOS had a problem. Try again in a minute.");
      }
      const reader = new StreamReader();
      let rest = "", cost: number | undefined;
      const decoder = new TextDecoder();
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        const lines = (rest + decoder.decode(chunk, { stream: true })).split("\n");
        rest = lines.pop()!;
        for (const l of lines) {
          if (!l.startsWith("data: ")) continue;
          const event = JSON.parse(l.slice(6)) as { type: string; charged?: number; code?: string; message?: string };
          if (event.type === "climbos_error") throw new CloudError(event.code!, event.message!);
          if (event.type === "climbos_charge") cost = (event.charged ?? 0) / 1e6;
          else reader.read(event as Parameters<StreamReader["read"]>[0]);
        }
      }
      return { ...reader.reply, cost };
    },
  };
}
export async function writePeople(token: string, team: string, audience: string, count: number, model: string, signal: AbortSignal) {
  try {
    const people = await new Analyst(gateway(token, team), model, signal).people(audience, count, randomUUID);
    return people.map((p) => ({ ...p, name: p.name.slice(0, 80), gender: p.gender.slice(0, 40), country: p.country.slice(0, 80), language: p.language.slice(0, 80), occupation: p.occupation.slice(0, 120), temperament: p.temperament.slice(0, 600) }));
  } catch (e) {
    if (e instanceof ClaudeError) throw new CloudError(e.needs ?? "claude", e.message);
    throw e;
  }
}
