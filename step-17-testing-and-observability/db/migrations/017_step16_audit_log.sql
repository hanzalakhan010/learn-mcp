-- Who called which tool, when, and how it ended. Never the arguments, a
-- result's text, an email address or a secret: only IDs and fixed words.
CREATE TABLE audit_log (
  org_id text NOT NULL,
  audit_id text NOT NULL,
  -- A person's ID, or service:<name> for work with no person behind it.
  actor text NOT NULL,
  action text NOT NULL,
  outcome text NOT NULL
    CHECK (outcome IN ('ok', 'refused', 'rate_limited', 'confirmation_required', 'error')),
  request_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, audit_id)
);

CREATE INDEX audit_log_recent ON audit_log (org_id, created_at DESC, audit_id DESC);

ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;
CREATE POLICY audit_log_tenant ON audit_log
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Add and read only. The Worker cannot change or erase its own trail.
GRANT SELECT, INSERT ON audit_log TO stockroom_step16_connector;
