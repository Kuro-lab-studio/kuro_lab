-- KUROLAB public status monitoring history and incident records.
-- Stored in kuro-backend-data; no user/profile/market business rows are modified.
CREATE TABLE IF NOT EXISTS kuro_status_component_state (
  component_id TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  consecutive_successes INTEGER NOT NULL DEFAULT 0,
  last_checked_at TEXT,
  last_success_at TEXT,
  last_failure_at TEXT,
  last_latency_ms INTEGER,
  last_error TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS kuro_status_check_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  component_id TEXT NOT NULL,
  status TEXT NOT NULL,
  checked_at TEXT NOT NULL,
  latency_ms INTEGER,
  detail TEXT
);
CREATE INDEX IF NOT EXISTS idx_kuro_status_history_component_time
  ON kuro_status_check_history(component_id, checked_at);

CREATE TABLE IF NOT EXISTS kuro_status_incidents (
  id TEXT PRIMARY KEY,
  component_id TEXT,
  service_name TEXT NOT NULL,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  severity TEXT NOT NULL,
  status TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'manual',
  started_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  resolved_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_kuro_status_incidents_status_time
  ON kuro_status_incidents(status, started_at);

CREATE TABLE IF NOT EXISTS kuro_status_monitor_meta (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  last_started_at TEXT,
  last_completed_at TEXT,
  last_error TEXT
);

 
-- KUROADMIN status-management audit trail.
CREATE TABLE IF NOT EXISTS kuro_status_admin_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  incident_id TEXT,
  action TEXT NOT NULL,
  actor_user_id TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  details TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_kuro_status_admin_audit_created
  ON kuro_status_admin_audit(created_at);
