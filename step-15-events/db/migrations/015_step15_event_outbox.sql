-- The transactional outbox. An event row is written in the same transaction as
-- the order that caused it, so a rolled-back order leaves no event and a
-- committed order never loses one. It also answers list_recent_events.
CREATE TABLE event_outbox (
  org_id text NOT NULL,
  event_id text NOT NULL,
  name text NOT NULL
    CHECK (name IN ('order.created', 'sales.threshold_reached')),
  -- Says what the event is about, so the same fact is never recorded twice.
  dedupe_key text NOT NULL,
  payload jsonb NOT NULL,
  -- The tenant envelope of the call that caused the event.
  user_id text NOT NULL,
  request_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  -- A short lease, so two copies of one queue message are not sent together.
  claimed_until timestamptz,
  delivered_at timestamptz,
  PRIMARY KEY (org_id, event_id),
  UNIQUE (org_id, dedupe_key)
);

CREATE INDEX event_outbox_recent ON event_outbox (org_id, created_at DESC, event_id DESC);
CREATE INDEX event_outbox_unpublished ON event_outbox (org_id, created_at)
  WHERE published_at IS NULL;

ALTER TABLE event_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE event_outbox FORCE ROW LEVEL SECURITY;
CREATE POLICY event_outbox_tenant ON event_outbox
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- No DELETE: the Worker records events but never erases them.
GRANT SELECT, INSERT, UPDATE ON event_outbox TO stockroom_step15_connector;
