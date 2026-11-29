// The CSV import's consent confirmation. The import page shows this wording next
// to its checkbox, and the server stores exactly this text with the import
// (lead_imports.attestation_text), so the record says what the person agreed to.

export const IMPORT_ATTESTATION =
  "I have permission to contact everyone in this file. Each person agreed to hear from me or is already my customer, as the file says, and I can show how and when I got their permission.";

/** What a finished import reports back, from import_leads() or the worker. */
export type LeadImportResult = {
  added: number;
  with_consent: number;
  /** People whose file said they agreed, imported with no consent because the box wasn't ticked. */
  consent_dropped: number;
  /** People with a personal email address (Gmail and the like), saved as consumers. */
  free_mail_consumers: number;
  skipped: { line: number; reason: string }[];
};
