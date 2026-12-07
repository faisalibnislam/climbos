// Desktop twin of crm-actions.ts (docs/stage4-conversion.md, "Actions").
// Every action here only uses the signed-in person's client (tables and RPCs under
// row-level security), refresh() and redirect(), so the original code runs in the window.
export const DESKTOP_AS_IS = ["updateCompany", "addPerson", "addCompanyNote", "deleteCompany", "createDeal", "updateDeal", "deleteDeal", "moveDealStage", "setDealProbability", "erasePerson", "savePipelineStages", "deletePipelineStage"] as const;
