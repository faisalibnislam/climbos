// Desktop twin of outreach-campaign-actions.ts (docs/stage4-conversion.md, "Actions").
// Every campaign action only uses the signed-in person's client (row-level
// security and the outreach RPCs, which check the role as on the server), so
// the original code runs in the window. Writing first lines is a queued job
// (outreach_personalise) that the engine's worker runs; approval, scheduling
// and sending stay in the database and the worker, never the window.
export const DESKTOP_AS_IS = [
  "createCampaign",
  "createCampaignDraft",
  "renameCampaign",
  "saveSteps",
  "saveSettings",
  "saveMailboxes",
  "requestCampaignApproval",
  "setCampaignPaused",
  "sendCampaignTest",
  "cancelCampaign",
  "addPeople",
  "removePerson",
  "writeFirstLines",
  "setWorkspaceOutreachPaused",
  "duplicateCampaign",
  "archiveCampaign",
  "deleteCampaignDraft",
  "requestCampaignChanges",
  "discardCampaignChanges",
] as const;
