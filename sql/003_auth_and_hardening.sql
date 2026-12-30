-- Civil2PM Agent — Upgrade Tahap 1: Auth, Multi-Tenancy & Database Hardening
-- Menambahkan 3 tabel sistem (users, user_sessions, rate_limits),
-- kolom owner_user_id pada projects untuk isolasi data per pengguna (anti-IDOR),
-- serta hardening RLS & REVOKE hak akses anon/authenticated pada Supabase.

BEGIN;

-- 14. users (Akun pengguna PM / Admin)
CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  full_name VARCHAR(120) NOT NULL,
  email VARCHAR(160) NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  company_name VARCHAR(150),
  role VARCHAR(20) NOT NULL DEFAULT 'PM' CHECK (role IN ('PM', 'ADMIN')),
  is_demo_account BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (email = LOWER(email))
);

DROP TRIGGER IF EXISTS trg_users_updated_at ON users;
CREATE TRIGGER trg_users_updated_at
  BEFORE UPDATE ON users
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 15. user_sessions (Session persisten aman untuk Vercel Serverless)
CREATE TABLE IF NOT EXISTS user_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash VARCHAR(64) NOT NULL UNIQUE,
  user_agent VARCHAR(255),
  ip_address VARCHAR(64),
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_user_sessions_user ON user_sessions (user_id);
CREATE INDEX IF NOT EXISTS idx_user_sessions_expires ON user_sessions (expires_at);

-- 16. rate_limits (Rate limiter lintas instance Vercel Serverless berbasis PostgreSQL)
CREATE TABLE IF NOT EXISTS rate_limits (
  bucket_key VARCHAR(160) PRIMARY KEY,
  hit_count INTEGER NOT NULL DEFAULT 1 CHECK (hit_count > 0),
  window_expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rate_limits_expires ON rate_limits (window_expires_at);

-- Seed akun demo bawaan (Password: Civil2PM2026! — hash scrypt terverifikasi)
INSERT INTO users (id, full_name, email, password_hash, company_name, role, is_demo_account)
VALUES (
  '00000000-0000-4000-8000-000000000001',
  'Demo Project Manager',
  'demo.pm@civil2pm.app',
  'scrypt$7f4a92c1e8b304d6a5c2198e3b70f14a$d153e503b9aed3346f35a672b85420ac54e5fbfb8de259764721ef2c95c1efb69f87d25674717c03c7d34aa2af34b8a911245acb06ec0fb1a27f04bab56753fe',
  'PT Melati Konstruksi Demo',
  'PM',
  TRUE
)
ON CONFLICT (id) DO UPDATE SET
  password_hash = EXCLUDED.password_hash;

-- Tambahkan kolom owner_user_id pada projects untuk isolasi multi-tenant
ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS owner_user_id UUID REFERENCES users(id) ON DELETE CASCADE;

UPDATE projects
SET owner_user_id = '00000000-0000-4000-8000-000000000001'
WHERE owner_user_id IS NULL;

ALTER TABLE projects
  ALTER COLUMN owner_user_id SET NOT NULL;

CREATE INDEX IF NOT EXISTS idx_projects_owner ON projects (owner_user_id, created_at DESC);

-- ==============================================================================
-- Hardening Keamanan Supabase: Cabut akses anon/authenticated & aktifkan RLS
-- (Koneksi backend Express via role postgres tetap berjalan penuh)
-- ==============================================================================
DO $$
DECLARE
  tbl RECORD;
BEGIN
  FOR tbl IN
    SELECT tablename
    FROM pg_tables
    WHERE schemaname = 'public'
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl.tablename);
  END LOOP;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon;
    REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon;
    REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM anon;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON ALL TABLES IN SCHEMA public FROM authenticated;
    REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM authenticated;
    REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM authenticated;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM authenticated;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM authenticated;
  END IF;
END
$$;

COMMIT;
