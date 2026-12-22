-- A report is now also an MCP task, and a task can be cancelled. The row is
-- written before the Workflow starts, so 'cancelled' is a state of its own
-- rather than a refusal.
ALTER TABLE reports DROP CONSTRAINT reports_status_check;
ALTER TABLE reports ADD CONSTRAINT reports_status_check
  CHECK (status IN ('running', 'awaiting_approval', 'published', 'refused', 'errored', 'cancelled'));
