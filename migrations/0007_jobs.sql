CREATE TABLE jobs (
  name VARCHAR(60) NOT NULL,
  run_key VARCHAR(60) NOT NULL,
  status VARCHAR(10) NOT NULL,
  started_at DATETIME(3) NOT NULL,
  finished_at DATETIME(3) NULL,
  error VARCHAR(500) NULL,
  PRIMARY KEY (name, run_key)
);
