-- Daily rotation of repository enrichment: remember when each repository was last enriched,
-- so un-enriched repositories are prioritised and earlier measurements are not overwritten.
ALTER TABLE repositories ADD COLUMN enriched_at TEXT;
UPDATE repositories SET enriched_at = (SELECT last_checked_at FROM assets WHERE assets.id = repositories.asset_id) WHERE enrich_level = 'enriched';
