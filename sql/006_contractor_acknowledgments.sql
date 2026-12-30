-- Civil2PM Agent — Konfirmasi Dua Arah Subkontraktor (Closed-Loop HITL)
-- Menambahkan tabel contractor_acknowledgments tanpa mengubah 13 tabel domain inti 3NF,
-- dilengkapi RLS & pencabutan hak akses anon/authenticated pada Supabase.

BEGIN;

CREATE TABLE IF NOT EXISTS contractor_acknowledgments (
  approval_id UUID PRIMARY KEY REFERENCES pending_approvals(id) ON DELETE CASCADE,
  contractor_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  response_status VARCHAR(20) NOT NULL CHECK (response_status IN ('CONFIRMED', 'NEEDS_DISCUSSION')),
  response_note TEXT,
  responded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_contractor_ack_user ON contractor_acknowledgments (contractor_user_id, responded_at DESC);

ALTER TABLE public.contractor_acknowledgments ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE public.contractor_acknowledgments FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE public.contractor_acknowledgments FROM authenticated;
  END IF;
END
$$;

COMMIT;
