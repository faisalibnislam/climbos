// Synced (climbos_team): what each Mac reports about its local AI models (models/manager.ts publishReport), written
// only when it changes, so Owners and Admins see every team Mac in Admin › Local AI models.
export const MODELS_TEAM_SCHEMA = `
  create table if not exists climbos_team.device_models (
    device_id text primary key,
    report jsonb not null,
    report_hash text not null,
    updated_at timestamptz not null default now()
  );
`;
