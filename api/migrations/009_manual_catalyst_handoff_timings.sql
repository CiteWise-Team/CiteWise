-- Add handoff_mode ('auto' | 'manual') to catalyst_handoff_timings so manual copy-paste
-- transfers from CATalyst into CiteWise are tracked alongside automated Draft in CiteWise imports.
ALTER TABLE catalyst_handoff_timings
ADD COLUMN IF NOT EXISTS handoff_mode TEXT NOT NULL DEFAULT 'auto';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'catalyst_handoff_timings_handoff_mode_check'
  ) THEN
    ALTER TABLE catalyst_handoff_timings
    ADD CONSTRAINT catalyst_handoff_timings_handoff_mode_check
    CHECK (handoff_mode IN ('auto', 'manual'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_catalyst_handoff_timings_mode
ON catalyst_handoff_timings (handoff_mode, started_at DESC);
