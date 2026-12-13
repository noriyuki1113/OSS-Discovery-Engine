-- Delta sync to Cloudflare D1: hash of each row last pushed, so a daily sync only writes changed rows
-- (D1 Free plan: 100k rows written/day). Unused (empty) on D1 itself.
CREATE TABLE IF NOT EXISTS sync_state (
  tbl TEXT NOT NULL,
  pk TEXT NOT NULL,
  hash TEXT NOT NULL,
  PRIMARY KEY (tbl, pk)
);
