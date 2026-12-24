// The cloud counts who clicked without the engine, so the two are held to the same path and the same people here.
import { AD_CLICK, clickers } from "@climbos/cloud/journeys";
import { landingSetup, newRun, personas, SERP, type Interview, type Setup, type Visit } from "@climbos/engine";
import { expect, test } from "vitest";

const setup = { url: "https://scene.climbos.invalid/", mode: "motivation", devices: "desktop", personas: personas.slice(0, 6), subject: { type: "searchAd", title: "emergency plumber", files: [], fields: { headlines: "A\nB\nC", seed: "s" } } } as unknown as Setup;

test("the cloud and the engine look for the same page", () => expect(AD_CLICK).toBe(SERP.own));

test("the cloud counts the same people the engine sends on: those who clicked the ad itself", () => {
  const run = newRun("r", setup), steps = (...paths: string[]) => paths.map((p) => ({ url: `https://scene.climbos.invalid${p}` })) as Visit["steps"], interview = {} as Interview, finished = { finished: {} };
  const visits: Visit[] = [["/", "/ad/own"], ["/ad/own/site/2"], ["/", "/ad/2", "/result/1"], ["/ad/owner"], ["/ad/own"], ["/ad/own"]].map((paths, i) => ({ ...run.visits[i]!, status: finished, interview, steps: steps(...paths) }));
  visits[4] = { ...visits[4]!, interview: undefined };
  visits[5] = { ...visits[5]!, status: { stopped: {} } };
  const going = landingSetup({ ...setup, subject: undefined }, { ...run, visits });
  // The second clicked only a link under the ad, which has a page of its own.
  expect(going.personas).toEqual(personas.slice(0, 1));
  expect(clickers(visits.map((v) => ({ body: JSON.stringify(v) })))).toBe(going.personas.length);
});
