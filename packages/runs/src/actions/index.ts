// The action catalog. Each module keeps its actions in its own file and adds
// its list here; keys are "<module>.<verb>" and never change once used (runs
// store them).

import type { ActionDef } from "../types";
import { commonActions } from "./common";
import { leadsActions } from "./leads";
import { outreachActions } from "./outreach";
import { partnerActions } from "./partners";
import { pageActions } from "./pages";
import { moneyActions } from "./money";
import { journeyActions } from "./journeys";
import { siteActions } from "./site";
import { measureActions } from "./measure";
import { contentActions } from "./content";
import { insightsActions } from "./insights";
import { adsActions } from "./ads";
import { experimentActions } from "./experiments";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyAction = ActionDef<any, any>;

const ALL: readonly AnyAction[] = [
  ...leadsActions,
  ...outreachActions,
  ...partnerActions,
  ...journeyActions,
  ...commonActions,
  ...pageActions,
  ...moneyActions,
  ...siteActions,
  ...measureActions,
  ...contentActions,
  ...insightsActions,
  ...adsActions,
  ...experimentActions,
];

export const ACTIONS: ReadonlyMap<string, AnyAction> = (() => {
  const m = new Map<string, AnyAction>();
  for (const a of ALL) {
    if (m.has(a.key)) throw new Error(`Two actions use the key ${a.key}.`);
    m.set(a.key, a);
  }
  return m;
})();

export function actionFor(key: string): AnyAction {
  const a = ACTIONS.get(key);
  if (!a) throw new Error(`Unknown action: ${key}.`);
  return a;
}
