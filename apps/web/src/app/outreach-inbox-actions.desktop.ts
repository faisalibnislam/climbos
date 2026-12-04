// Desktop twin of outreach-inbox-actions.ts (docs/stage4-conversion.md, "Actions").
// Labels, snooze, reminders, drafts and replies are RPCs under the signed-in
// person's client, so the original code runs in the window. sendReply only
// queues the reply (send_outreach_reply); the engine's worker sends it from
// the same Gmail or Outlook mailbox, in the thread.
// The Unibox basics (bulk changes, files, new emails, forwards, a deal from a reply) are RPCs and
// row-level-security writes under the same client too.
export const DESKTOP_AS_IS = [
  "setThreadLabel",
  "updateThread",
  "saveDraft",
  "sendReply",
  "saveLabel",
  "deleteLabel",
  "bulkUpdateThreads",
  "bulkLabelThreads",
  "addAttachment",
  "removeAttachment",
  "attachmentFile",
  "saveNewDraft",
  "discardNewDraft",
  "sendNewEmail",
  "forwardMessage",
  "createDealFromThread",
] as const;
