// The steps each kind of background job goes through, in order, in the same words the
// worker reports (apps/worker/src/tasks). The progress panel uses them to show what's
// done and what's next, and to place the bar when the worker gives no percent.

export const JOB_STAGES = {
  lead_search: ["Looking up the place", "Picking the largest cities", "Searching the map", "Tidying the results"],
  funding_search: ["Reading recent Form D filings", "Reading each filing", "Tidying the results"],
  enrich_company: ["Reading their website", "Working out their email pattern", "Finding each person's email", "Looking up LinkedIn profiles", "Saving and scoring"],
  bulk_enrich: ["Enriching companies"],
  leads_import: ["Importing your file"],
  rescore_companies: ["Re-scoring companies", "Updating intelligence"],
  topic_rebuild: ["Reading what each company does", "Grouping companies by topic", "Naming the groups", "Saving the groups", "Comparing with your customers"],
  site_audit: ["Reading your website", "Building your plan", "Saving your plan"],
  profile_suggest: ["Reading your website", "Suggesting with local AI", "Checking each suggestion against its source", "Saving suggestions"],
  profile_rerank: ["Waiting for your edits to settle", "Re-scoring fit against who buys", "Re-reading signals against what you sell and your triggers", "Updating intent and opportunity scores", "Matching opportunities to your offers and pains"],
  infra_check: ["Reading their home page", "Checking the certificate and HTTPS", "Saving"],
  company_profile: ["Reading their website", "Reading what the pages say", "Writing the summary and lists (Qwen)", "Saving the profile"],
  google_sync: ["Connecting to Google", "Reading Search Console", "Reading Analytics", "Saving"],
  commerce_sync: ["Connecting to your store", "Reading recent orders", "Building customer segments"],
  livoform_import: ["Importing Livoform responses"],
} as const satisfies Record<string, readonly string[]>;
