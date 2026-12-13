-- DOMAIN REBIRTH ENGINE: lapsed domains of past sites / dormant repositories, judged as a lawful rebuild candidate.
-- Official site URLs written in a repository README (local only; feeds domain discovery).
CREATE TABLE IF NOT EXISTS repo_site_urls (
  asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  source TEXT NOT NULL,                   -- readme
  found_at TEXT NOT NULL,
  PRIMARY KEY (asset_id, url)
);
-- Relations between assets (repository -> its former site domain, acquisition/website -> domain).
CREATE TABLE IF NOT EXISTS asset_links (
  from_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  to_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  relation TEXT NOT NULL,                 -- homepage | readme_site | same_site
  evidence_url TEXT,
  verified INTEGER NOT NULL DEFAULT 0,    -- 1 = an archived page of the site links back to the repository
  found_at TEXT NOT NULL,
  PRIMARY KEY (from_id, to_id, relation)
);
CREATE INDEX IF NOT EXISTS idx_asset_links_to ON asset_links(to_id);
-- Current rebirth assessment per domain asset (history of availability changes lives in asset_snapshots 'history').
CREATE TABLE IF NOT EXISTS domain_rebirth (
  asset_id TEXT PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE,
  domain TEXT NOT NULL,
  availability TEXT NOT NULL DEFAULT 'unknown',
  availability_reason TEXT,
  availability_checked_at TEXT,
  wayback TEXT,                           -- JSON {first,last,captures,activeYears,years}
  wayback_checked_at TEXT,
  spam_status TEXT NOT NULL DEFAULT 'unknown',
  spam TEXT,                              -- JSON {checked, findings, pages:[{timestamp,title,lang,archiveUrl}]}
  spam_checked_at TEXT,
  linkage TEXT NOT NULL DEFAULT 'none',
  rights TEXT,                            -- JSON: domain / content / code / brand, judged separately
  cost TEXT,                              -- JSON: registration reference price, rebuild effort (estimate), monetization hypotheses
  score INTEGER,
  excluded TEXT,
  parts TEXT,                             -- JSON
  notes TEXT,                             -- JSON
  rules TEXT,
  evaluated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_domain_rebirth_state ON domain_rebirth(availability, score);
-- Reference registration prices per TLD (official public price list), refreshed weekly. Local only.
CREATE TABLE IF NOT EXISTS tld_prices (
  tld TEXT PRIMARY KEY,
  registration TEXT NOT NULL,
  renewal TEXT NOT NULL,
  currency TEXT NOT NULL,
  source TEXT NOT NULL,
  fetched_at TEXT NOT NULL
);
