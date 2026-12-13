-- WEB OPPORTUNITY ATLAS — initial schema (SQLite / Cloudflare D1 compatible)
-- Principles:
--  * Raw external data (asset_snapshots.raw_json, historical_evidence) is kept separate from AI/derived analysis
--    (evaluations, agent_reviews, venture_proposals ...).
--  * Every asset has exactly one row in `assets` (the DIGITAL ASSET PASSPORT). Type tables extend it 1:1.
--  * Dedup key = (asset_type, canonical_key). canonical_key is a normalized URL / "github:<repo id>" / domain.
--  * All timestamps are ISO-8601 UTC strings.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS sources (
  id TEXT PRIMARY KEY,                    -- e.g. 'github-api'
  name TEXT NOT NULL,
  kind TEXT NOT NULL,                     -- api | rss | dataset | manual | marketplace
  base_url TEXT NOT NULL,
  terms_url TEXT,
  api_available TEXT NOT NULL,            -- yes | no | partial | unknown
  auth TEXT NOT NULL,                     -- none | token | api_key | oauth | login
  pricing TEXT,
  rate_limit TEXT,
  commercial_terms TEXT,
  storage_terms TEXT,
  fields TEXT,                            -- JSON array of fetchable fields
  access_mode TEXT NOT NULL,              -- automated | manual_only | disabled
  status TEXT NOT NULL DEFAULT 'unknown', -- ok | degraded | blocked | unknown
  last_checked_at TEXT,
  last_error TEXT,
  notes TEXT
);

CREATE TABLE IF NOT EXISTS source_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id TEXT NOT NULL REFERENCES sources(id),
  job_id INTEGER REFERENCES jobs(id),
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL,                   -- running | ok | partial | failed | skipped
  requests INTEGER NOT NULL DEFAULT 0,
  items_fetched INTEGER NOT NULL DEFAULT 0,
  items_new INTEGER NOT NULL DEFAULT 0,
  error TEXT
);
CREATE INDEX IF NOT EXISTS idx_source_runs_source ON source_runs(source_id, started_at);

CREATE TABLE IF NOT EXISTS assets (
  id TEXT PRIMARY KEY,                    -- ATL-<TYPE>-<hash>
  asset_type TEXT NOT NULL,               -- website | business | repository | domain | dataset | acquisition
  canonical_key TEXT NOT NULL,
  name TEXT NOT NULL,
  url TEXT,
  owner TEXT,
  status TEXT NOT NULL DEFAULT 'DISCOVERED', -- workflow state (DISCOVERED ... MONETIZATION, ON_HOLD, REJECTED)
  current_state TEXT,                     -- e.g. OSS classification / site status
  summary TEXT,
  tags TEXT,                              -- JSON array
  favorite INTEGER NOT NULL DEFAULT 0,
  approval_state TEXT NOT NULL DEFAULT 'none', -- none | pending | approved | rejected
  first_seen_at TEXT NOT NULL,
  last_checked_at TEXT NOT NULL,
  UNIQUE(asset_type, canonical_key)
);
CREATE INDEX IF NOT EXISTS idx_assets_type_status ON assets(asset_type, status);

CREATE TABLE IF NOT EXISTS websites (
  asset_id TEXT PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE,
  operator TEXT,
  launched TEXT,
  market TEXT,
  category TEXT,
  features TEXT,                          -- JSON
  uniqueness TEXT,
  revenue_model TEXT,                     -- JSON
  pricing TEXT,
  traffic_estimate TEXT,                  -- JSON {value,basis,source_url,claim_type}
  tech_stack TEXT,                        -- JSON
  competitors TEXT,                       -- JSON
  success_factors TEXT,                   -- JSON (analysis)
  business_ideas TEXT,                    -- JSON (analysis)
  japan_presence TEXT
);

CREATE TABLE IF NOT EXISTS businesses (
  asset_id TEXT PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE,
  model TEXT,
  lesson TEXT,
  details TEXT                            -- JSON
);

CREATE TABLE IF NOT EXISTS repositories (
  asset_id TEXT PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE,
  github_id INTEGER NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  html_url TEXT NOT NULL,
  owner_login TEXT,
  owner_type TEXT,
  description TEXT,
  stars INTEGER, forks INTEGER, watchers INTEGER, open_issues INTEGER,
  contributors INTEGER,
  language TEXT,
  topics TEXT,                            -- JSON
  created_at TEXT, pushed_at TEXT, last_commit_at TEXT, last_release_at TEXT,
  archived INTEGER NOT NULL DEFAULT 0,
  disabled INTEGER NOT NULL DEFAULT 0,
  is_fork INTEGER NOT NULL DEFAULT 0,
  homepage TEXT,
  license_spdx TEXT,
  oss_class TEXT,                         -- primary classification
  oss_flags TEXT,                         -- JSON array of all matching classes
  successor TEXT,                         -- JSON {name,url,evidence}
  maintainer_wanted INTEGER NOT NULL DEFAULT 0,
  deprecation_notice TEXT,
  package_usage TEXT,                     -- JSON {registry, name, downloads, deprecated}
  recent_issue_activity INTEGER,          -- issues/PRs updated in last 90d (when fetched)
  security_checked INTEGER NOT NULL DEFAULT 0, -- 1 = advisory DB was actually queried for its package
  enrich_mode TEXT,                       -- api | git
  enrich_level TEXT NOT NULL DEFAULT 'search' -- search | enriched
);
CREATE INDEX IF NOT EXISTS idx_repos_class ON repositories(oss_class, stars);

CREATE TABLE IF NOT EXISTS domains (
  asset_id TEXT PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE,
  domain TEXT NOT NULL UNIQUE,
  registrar TEXT,
  registered_at TEXT,
  expires_at TEXT,
  rdap_status TEXT,                       -- JSON
  wayback_first TEXT, wayback_last TEXT, wayback_captures INTEGER,
  previous_use TEXT,
  acquisition_route TEXT                  -- A | B | C | D | E
);

CREATE TABLE IF NOT EXISTS datasets (
  asset_id TEXT PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE,
  provider TEXT,
  domain TEXT,
  api_url TEXT,
  record_count TEXT,                      -- JSON {value,source_url,as_of}
  formats TEXT,                           -- JSON
  has_api INTEGER,
  auth TEXT,
  rate_limit TEXT,
  update_frequency TEXT,
  license TEXT,
  license_url TEXT,
  commercial_use TEXT,
  redistribution TEXT,
  attribution_required INTEGER,
  cost TEXT,
  quality_notes TEXT,
  synergy TEXT,                           -- JSON
  new_business_idea TEXT
);

CREATE TABLE IF NOT EXISTS acquisitions (
  asset_id TEXT PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,                     -- dormant_site | listing
  marketplace TEXT,
  past_operation TEXT,
  operating_period TEXT,
  site_status TEXT,                       -- shutting_down | shut_down | for_sale | seeking_maintainer | stale | unknown
  status_source_url TEXT,
  status_date TEXT,
  reason_stopped TEXT,
  remaining_demand TEXT,
  acquisition_route TEXT,                 -- A | B | C | D | E
  route_rationale TEXT,
  rights_notes TEXT,
  asking_price TEXT,
  rebuild_idea TEXT,
  monetization_after TEXT
);

CREATE TABLE IF NOT EXISTS asset_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL,
  captured_at TEXT NOT NULL,
  content_hash TEXT NOT NULL,             -- sha256 of raw_json (skip identical snapshots)
  raw_json TEXT NOT NULL                  -- original external payload (untrusted data, never executed)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_snapshot_hash ON asset_snapshots(asset_id, content_hash);

CREATE TABLE IF NOT EXISTS historical_evidence (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  evidence_type TEXT NOT NULL,            -- web_archive | star_history | release | package_downloads | media | community | backlinks | revenue_disclosure | sale | review | shutdown_notice | repo_metadata | official_page | license_text
  period TEXT NOT NULL,                   -- past | current
  claim TEXT NOT NULL,
  value TEXT,
  url TEXT NOT NULL,
  retrieved_at TEXT NOT NULL,
  confidence TEXT NOT NULL,               -- high | medium | low
  claim_type TEXT NOT NULL DEFAULT 'measured', -- measured | verified | reported_by_operator | third_party_estimate | unverified
  UNIQUE(asset_id, evidence_type, url, claim)
);
CREATE INDEX IF NOT EXISTS idx_evidence_asset ON historical_evidence(asset_id);

CREATE TABLE IF NOT EXISTS license_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  detected_spdx TEXT,
  license_category TEXT NOT NULL,         -- permissive | weak_copyleft | strong_copyleft | network_copyleft | source_available | public_domain | none | unknown | multiple
  commercial_use TEXT NOT NULL,           -- allowed | allowed_with_conditions | restricted | unclear
  scope_note TEXT NOT NULL,               -- GitHub detection != whole-product license
  license_path TEXT,
  license_text_sha256 TEXT,
  license_text TEXT,                      -- full text when fetched
  extra_license_files TEXT,               -- JSON
  checked_at TEXT NOT NULL,
  UNIQUE(asset_id, license_text_sha256)
);

CREATE TABLE IF NOT EXISTS security_findings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  source TEXT NOT NULL,                   -- osv | github-advisory | manual
  advisory_id TEXT,
  severity TEXT,                          -- critical | high | medium | low | unknown
  summary TEXT,
  url TEXT,
  fixed INTEGER,
  found_at TEXT NOT NULL,
  UNIQUE(asset_id, source, advisory_id)
);

CREATE TABLE IF NOT EXISTS market_signals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  asset_id TEXT REFERENCES assets(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL,
  signal_type TEXT NOT NULL,              -- hn_mention | trending | downloads | search_interest | listing
  title TEXT,
  url TEXT NOT NULL,
  value REAL,
  observed_at TEXT NOT NULL,
  UNIQUE(source_id, url, signal_type)
);

CREATE TABLE IF NOT EXISTS financial_claims (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  metric TEXT NOT NULL,                   -- MRR | ARR | revenue | profit | sale_price | users | traffic | other
  value TEXT NOT NULL,
  currency TEXT,
  as_of TEXT,
  claim_type TEXT NOT NULL,               -- verified | reported_by_operator | third_party_estimate | unverified
  source_url TEXT NOT NULL,
  quote TEXT,
  recorded_at TEXT NOT NULL,
  UNIQUE(asset_id, metric, value, source_url)
);

CREATE TABLE IF NOT EXISTS evaluations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  rubric TEXT NOT NULL,                   -- web_v1 | oss_v1 | dataset_v1
  score INTEGER,                          -- NULL when held (insufficient evidence)
  breakdown TEXT NOT NULL,                -- JSON per criterion {points,max,reason,evidence_ids}
  evidence_confidence TEXT NOT NULL,      -- high | medium | low | insufficient
  band TEXT NOT NULL,                     -- top | focus | candidate | watch | low | held
  hard_gates TEXT NOT NULL,               -- JSON [{gate,status:pass|fail|unknown,reason}]
  gate_status TEXT NOT NULL,              -- pass | fail | unknown
  evaluator TEXT NOT NULL,                -- 'rules:v1' or agent role
  evaluated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_eval_asset ON evaluations(asset_id, evaluated_at);

CREATE TABLE IF NOT EXISTS agent_reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  role TEXT NOT NULL,                     -- CEO | CSO | CFO | CTO | CPO | DATA_SCOUT | OSS_SCOUT | MA_SCOUT | LEGAL_SECURITY | AUDITOR
  engine TEXT NOT NULL,                   -- 'rules:v1' | model id. Same-model roles are NOT independent external audits.
  stance TEXT NOT NULL,                   -- support | conditional | oppose | abstain
  summary TEXT NOT NULL,
  evidence_ids TEXT NOT NULL,             -- JSON array of historical_evidence ids (must be non-empty unless abstain)
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS portfolio_projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  url TEXT,
  repo TEXT,
  priority INTEGER NOT NULL DEFAULT 3,    -- 1 = main business
  status TEXT NOT NULL DEFAULT 'active',
  keywords TEXT,                          -- JSON array used for synergy matching
  notes TEXT,
  verified TEXT                           -- what has been verified about it
);

CREATE TABLE IF NOT EXISTS project_improvements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL REFERENCES portfolio_projects(id),
  title TEXT NOT NULL,
  current_issue TEXT, competitor_strength TEXT, feature TEXT, differentiation TEXT,
  oss_candidates TEXT, data_needed TEXT,
  difficulty TEXT, estimated_cost TEXT, expected_effect TEXT, validation TEXT,
  priority INTEGER, claude_code_prompt TEXT,
  sources TEXT,
  status TEXT NOT NULL DEFAULT 'proposed', -- proposed | approved | rejected | done
  created_at TEXT NOT NULL,
  UNIQUE(project_id, title)
);

CREATE TABLE IF NOT EXISTS venture_proposals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL UNIQUE,
  customer TEXT NOT NULL, problem TEXT NOT NULL, competitors TEXT NOT NULL,
  revenue_model TEXT NOT NULL, differentiation TEXT NOT NULL, validation TEXT NOT NULL,
  based_on_assets TEXT NOT NULL,          -- JSON asset ids
  checklist TEXT,                         -- JSON of the 9 VENTURE LAB conditions
  status TEXT NOT NULL DEFAULT 'proposed',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS acquisition_plans (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  stage TEXT NOT NULL,
  route TEXT NOT NULL,
  costs TEXT NOT NULL,                    -- JSON {purchase, migration, data, security, rights, running}
  scenarios TEXT NOT NULL,                -- JSON {conservative, standard, optimistic} (assumptions explicit)
  risks TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS approvals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  action TEXT NOT NULL,                   -- one of the gated actions (see src/core/approvals.ts)
  target TEXT NOT NULL,
  payload_hash TEXT NOT NULL,             -- approval is bound to the exact payload
  payload TEXT NOT NULL,
  necessity TEXT NOT NULL, cost TEXT NOT NULL, effect TEXT NOT NULL, risk TEXT NOT NULL, alternatives TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', -- pending | approved | rejected | expired | executed
  requested_by TEXT NOT NULL,
  requested_at TEXT NOT NULL,
  decided_by TEXT,
  decided_at TEXT,
  UNIQUE(action, payload_hash)
);

CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,                     -- daily | weekly | monthly | initial
  period TEXT NOT NULL,
  markdown TEXT NOT NULL,
  data TEXT NOT NULL,                     -- JSON payload used to render
  created_at TEXT NOT NULL,
  UNIQUE(kind, period)
);

CREATE TABLE IF NOT EXISTS jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  lock_key TEXT,                          -- non-null while running (unique => no duplicate execution)
  status TEXT NOT NULL,                   -- queued | running | ok | failed | dead
  attempt INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  next_run_at TEXT,
  cursor TEXT,                            -- resume point (JSON)
  started_at TEXT, finished_at TEXT,
  error TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_jobs_lock ON jobs(lock_key) WHERE lock_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS execution_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER REFERENCES jobs(id),
  level TEXT NOT NULL,
  message TEXT NOT NULL,
  at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS cost_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  service TEXT NOT NULL,                  -- github-api | workers-ai | d1 | ...
  unit TEXT NOT NULL,                     -- requests | neurons | rows_read ...
  quantity REAL NOT NULL,
  cost_usd REAL NOT NULL DEFAULT 0,
  at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT,
  detail TEXT,
  prev_hash TEXT NOT NULL,
  hash TEXT NOT NULL,                     -- sha256(prev_hash|actor|action|target|detail|at): tamper-evident chain
  at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
