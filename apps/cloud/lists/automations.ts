// Automations: what they are, their runs and the recipes. What the web server may call.
import { internal as i } from "../convex/_generated/api";

export const automations = {
  "automations.list": ["query", i.automations.list], "automations.get": ["query", i.automations.get], "automations.create": ["mutation", i.automations.create], "automations.save": ["mutation", i.automations.save], "automations.copy": ["mutation", i.automations.copy], "automations.remove": ["mutation", i.automations.remove],
  "automations.ask": ["mutation", i.automations.ask], "automations.withdraw": ["mutation", i.automations.withdraw], "automations.sendBack": ["mutation", i.automations.sendBack], "automations.approve": ["mutation", i.automations.approve], "automations.pause": ["mutation", i.automations.pause], "automations.resume": ["mutation", i.automations.resume],
  "automations.test": ["action", i.automationSteps.test], "automations.testSend": ["action", i.automationSteps.testSend], "automations.estimate": ["action", i.automationSteps.estimate],
  "automations.runs": ["query", i.automationRuns.list], "automations.run": ["query", i.automationRuns.get], "automations.counts": ["query", i.automationRuns.counts], "automations.eject": ["mutation", i.automationRuns.stop], "automations.retry": ["mutation", i.automationRuns.again],
  "recipes.list": ["query", i.automationRecipes.list], "recipes.use": ["mutation", i.automationRecipes.use],
} as const;
