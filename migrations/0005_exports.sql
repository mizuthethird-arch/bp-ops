CREATE TABLE exports (
  id CHAR(36) NOT NULL PRIMARY KEY,
  venue_id VARCHAR(64) NOT NULL,
  kind VARCHAR(30) NOT NULL,
  status VARCHAR(20) NOT NULL,
  s3_key VARCHAR(255) NOT NULL,
  requested_by VARCHAR(64) NOT NULL,
  expires_at DATETIME(3) NULL,
  KEY idx_exports_venue (venue_id, kind)
);
