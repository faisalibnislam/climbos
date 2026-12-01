// Desktop twin of topic-actions.ts (docs/stage4-conversion.md, "Actions"):
// each action uses only the signed-in person's client and RPCs (row-level
// security and the database's checks are the guard), and Regroup now queues
// the job the engine's worker runs, so they all run as they are.
export const DESKTOP_AS_IS = ["regroupTopics", "setLookalikeOn", "setExampleCustomer"] as const;
