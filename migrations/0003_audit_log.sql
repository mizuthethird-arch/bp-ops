CREATE TABLE audit_log (
  id CHAR(36) NOT NULL PRIMARY KEY,
  venue_id VARCHAR(64) NOT NULL,
  service VARCHAR(50) NOT NULL,
  actor_kind VARCHAR(20) NULL,
  actor_id VARCHAR(64) NULL,
  action VARCHAR(100) NOT NULL,
  entity VARCHAR(50) NULL,
  entity_id VARCHAR(64) NULL,
  data JSON NOT NULL,
  ip_hash VARCHAR(64) NULL,
  request_id VARCHAR(64) NULL,
  created_at DATETIME(3) NOT NULL,
  KEY idx_audit_log_venue_created (venue_id, created_at, id),
  KEY idx_audit_log_actor (venue_id, actor_id, created_at),
  KEY idx_audit_log_entity (venue_id, entity, created_at),
  KEY idx_audit_log_action (venue_id, action, created_at)
);
