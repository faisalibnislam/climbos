// Desktop twin of intel-actions.ts (docs/stage4-conversion.md, "Actions").
// Every action uses only the signed-in person's client, RPCs and tables
// (row-level security and the database's checks are the guard), and
// "Refresh now" already queues the rescore job the engine's worker runs:
// they all run as they are.
export const DESKTOP_AS_IS = [
  "setSignalStatus",
  "setTenderStatus",
  "setMarketMentionStatus",
  "saveMonitoringRules",
  "saveAlertFeeds",
  "setOpportunityStatus",
  "assignOpportunity",
  "saveOpportunityNotes",
  "createOpportunityTask",
  "setOpportunityTaskDone",
  "saveOfferField",
  "addOffer",
  "deleteOffer",
  "importOffers",
  "saveTopic",
  "archiveTopic",
  "saveIntelligenceSettings",
  "refreshIntelligence",
] as const;
