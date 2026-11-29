-- Separate from T1 setup timing: one row per successful Draft in CiteWise handoff.
CREATE TABLE IF NOT EXISTS catalyst_handoff_timings (
  id BIGSERIAL PRIMARY KEY,
  session_id TEXT NOT NULL,
  user_id TEXT,
  catalyst_workspace_id TEXT NOT NULL,
  started_at TIMESTAMPTZ NOT NULL,
  completed_at TIMESTAMPTZ NOT NULL,
  duration_seconds DOUBLE PRECISION NOT NULL CHECK (duration_seconds >= 0)
);
CREATE INDEX IF NOT EXISTS idx_catalyst_handoff_timings_session ON catalyst_handoff_timings (session_id, started_at DESC);

-- Server access uses the service role; do not expose participant timing rows to clients.
ALTER TABLE catalyst_handoff_timings ENABLE ROW LEVEL SECURITY;
