-- FULL WEBSITE REBIRTH ENGINE: whole past web businesses (domain, code, content, data, brand, operations) judged per component.
-- Restorability (what technically survives) and legal reuse (what we may use) are stored separately.
CREATE TABLE IF NOT EXISTS site_rebirth (
  asset_id TEXT PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE,
  category TEXT NOT NULL,                 -- shut_down_service | stale_site | seeking_successor | free_transfer | cheap_sale | oss_full_site | closed_site_code_on_github
  origin TEXT NOT NULL,                   -- seed (researched, sourced) | cross_match (derived from ATLAS data)
  site_url TEXT,
  domain TEXT,
  repo_asset_id TEXT,
  repo_url TEXT,
  domain_asset_id TEXT,
  transfer_offer TEXT NOT NULL DEFAULT 'unknown', -- free | for_sale | seeking_maintainer | open_source_only | none | unknown
  includes TEXT,                          -- JSON: what the operator said a transfer includes
  asking_price TEXT,                      -- as stated by the seller
  price_source_url TEXT,
  content_license TEXT,
  facts TEXT,                             -- JSON: past operation, period, status + source, traction claims (with claim types)
  archive TEXT,                           -- JSON: Wayback coverage by type (restorability only)
  archive_checked_at TEXT,
  commoncrawl TEXT,                       -- JSON {pages, indexes}
  commoncrawl_checked_at TEXT,
  components TEXT,                        -- JSON: 13 components x {obtainable, method, rights, cost, restorable, reuse, reuseTarget}
  restorability TEXT,                     -- summary label (technical)
  legal_reuse TEXT,                       -- summary label (legal)
  cost TEXT,                              -- JSON: acquisition range (JPY, approx.), rebuild effort (estimate)
  score INTEGER,
  excluded TEXT,
  parts TEXT,                             -- JSON
  tiers TEXT,                             -- JSON array: whole_site | low_cost | oss_full | deep | top
  rules TEXT,
  discovered_at TEXT NOT NULL,
  evaluated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_site_rebirth_score ON site_rebirth(score);
