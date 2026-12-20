// Automations, their runs and the recipes. What a signed-in browser may ask for.
import "server-only";

export const automationsDirect = [
  "automations.list", "automations.get", "automations.create", "automations.save", "automations.copy", "automations.remove", "automations.ask", "automations.withdraw", "automations.sendBack", "automations.approve", "automations.pause", "automations.resume",
  "automations.test", "automations.testSend", "automations.estimate", "automations.runs", "automations.run", "automations.counts", "automations.eject", "automations.retry", "recipes.list", "recipes.use",
] as const;
export const automationsCustom = {};
