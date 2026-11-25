CREATE TABLE feature_flags (
  venue_id VARCHAR(64) NOT NULL,
  `key` VARCHAR(100) NOT NULL,
  enabled TINYINT(1) NOT NULL DEFAULT 0,
  updated_by VARCHAR(64) NULL,
  updated_at DATETIME(3) NOT NULL,
  PRIMARY KEY (venue_id, `key`)
);
