// Desktop twin of ads-actions.ts (docs/stage4-conversion.md, "Actions").
// Accounts by id, the monthly limit and campaigns only touch the workspace's
// rows and RPCs as the signed-in person (row-level security; nothing reaches
// Meta or Google, the worker launches approved campaigns), so the originals run
// in the window. The file's Node-only helpers (opening sealed tokens, the ad
// platforms' app secrets) are used only by the three connected-account actions
// below, which stay unconverted until connections move to the engine:
// addConnectedAdAccount, refreshAdConnection, disconnectAdConnection.
export const DESKTOP_AS_IS = ["addAdAccount", "setSpendCap", "saveCampaign", "pauseCampaign", "resumeCampaign", "changeBudget", "deleteCampaign"] as const;
