CREATE TABLE share_links (
  token_hash CHAR(64) NOT NULL PRIMARY KEY,
  kind VARCHAR(30) NOT NULL,
  ref_id VARCHAR(64) NOT NULL,
  expires_at DATETIME(3) NOT NULL,
  KEY idx_share_links_expires (expires_at)
);
