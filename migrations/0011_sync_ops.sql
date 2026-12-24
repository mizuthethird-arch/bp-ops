CREATE TABLE sync_ops (
  id         CHAR(36)    NOT NULL PRIMARY KEY,
  venue_id   CHAR(36)    NOT NULL,
  staff_id   CHAR(36)    NOT NULL,
  kind       VARCHAR(20) NOT NULL,
  order_id   VARCHAR(60) NOT NULL,
  to_status  VARCHAR(20) NOT NULL,
  tapped_at  DATETIME(3) NOT NULL,
  result     VARCHAR(10) NOT NULL,
  status     VARCHAR(20) NULL,
  created_at DATETIME(3) NOT NULL,
  KEY idx_sync_ops_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
