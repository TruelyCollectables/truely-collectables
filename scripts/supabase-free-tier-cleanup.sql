-- Supabase Free-Tier Cleanup (Checklists + Internal Pricing/Rate-Limit Bloat)
-- Verified: 0 public storefront routes on truelycollectables.com read these tables.
-- Run in Supabase Dashboard -> SQL Editor (or via psql), then check Database Size under Billing -> Usage.

BEGIN;

TRUNCATE TABLE
  public.checklist_card_identities,
  public.checklist_cards,
  public.checklist_card_players,
  public.checklist_card_teams,
  public.checklist_players,
  public.checklist_sets,
  public.checklist_validation_queue,
  public.checklist_parallels,
  public.checklist_download_queue,
  public.checklist_nightly_run_items,
  public.checklist_nightly_runs,
  public.checklist_source_catalog,
  public.checklist_source_files,
  public.checklist_versions,
  public.checklist_import_runs,
  public.checklist_release_status_events,
  public.checklist_release_sources,
  public.checklist_releases,
  public.checklist_teams,
  public.tcos_checklist_download_queue,
  public.tcos_checklist_nightly_runs,
  public.tcos_kingmaker_price_entries,
  public.tcos_kingmaker_price_review_queue,
  public.tcos_kingmaker_price_pages,
  public.tcos_kingmaker_beckett_rematch_runs,
  public.tcos_mi_deal_scores,
  public.tcos_mi_market_observations,
  public.public_endpoint_rate_limit_events
RESTART IDENTITY CASCADE;

COMMIT;

-- Reclaim physical disk space back to Postgres / Supabase quota (cannot run inside a transaction block):
VACUUM FULL ANALYZE;
