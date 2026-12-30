-- Civil2PM Agent — Multi-Role RBAC (PM, SUPERVISOR, OWNER, CONTRACTOR)
-- Memperluas role pengguna dan menambahkan tabel project_members (tanpa mengubah 13 tabel inti 3NF),
-- lengkap dengan 4 akun demo per peran (password: Civil2PM2026!) serta proteksi RLS Supabase.

BEGIN;

-- 1. Perluas constraint role pada tabel users agar mendukung 4 peran aktif + ADMIN
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users
  ADD CONSTRAINT users_role_check
  CHECK (role IN ('PM', 'SUPERVISOR', 'OWNER', 'CONTRACTOR', 'ADMIN'));

-- 2. Tabel 17: project_members (Relasi akses multi-role pengguna ke proyek & stakeholder terkait)
CREATE TABLE IF NOT EXISTS project_members (
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  member_role VARCHAR(20) NOT NULL CHECK (member_role IN ('PM', 'SUPERVISOR', 'OWNER', 'CONTRACTOR')),
  stakeholder_id UUID REFERENCES stakeholders(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (project_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_project_members_user ON project_members (user_id, member_role);
CREATE INDEX IF NOT EXISTS idx_project_members_stakeholder
  ON project_members (project_id, stakeholder_id)
  WHERE stakeholder_id IS NOT NULL;

-- 3. Seed 4 Akun Demo per Peran (Password semua akun demo: Civil2PM2026!)
INSERT INTO users (id, full_name, email, password_hash, company_name, role, is_demo_account)
VALUES
  (
    '00000000-0000-4000-8000-000000000001',
    'Demo Project Manager',
    'demo.pm@civil2pm.app',
    'scrypt$7f4a92c1e8b304d6a5c2198e3b70f14a$d153e503b9aed3346f35a672b85420ac54e5fbfb8de259764721ef2c95c1efb69f87d25674717c03c7d34aa2af34b8a911245acb06ec0fb1a27f04bab56753fe',
    'PT Melati Konstruksi Demo',
    'PM',
    TRUE
  ),
  (
    '00000000-0000-4000-8000-000000000002',
    'Budi Santoso',
    'pengawas@civil2pm.app',
    'scrypt$7f4a92c1e8b304d6a5c2198e3b70f14a$d153e503b9aed3346f35a672b85420ac54e5fbfb8de259764721ef2c95c1efb69f87d25674717c03c7d34aa2af34b8a911245acb06ec0fb1a27f04bab56753fe',
    'PT Melati Konstruksi Demo',
    'SUPERVISOR',
    TRUE
  ),
  (
    '00000000-0000-4000-8000-000000000003',
    'Hendra Wijaya',
    'owner@civil2pm.app',
    'scrypt$7f4a92c1e8b304d6a5c2198e3b70f14a$d153e503b9aed3346f35a672b85420ac54e5fbfb8de259764721ef2c95c1efb69f87d25674717c03c7d34aa2af34b8a911245acb06ec0fb1a27f04bab56753fe',
    'PT Melati Properti',
    'OWNER',
    TRUE
  ),
  (
    '00000000-0000-4000-8000-000000000004',
    'CV Karya Bata',
    'subkon@civil2pm.app',
    'scrypt$7f4a92c1e8b304d6a5c2198e3b70f14a$d153e503b9aed3346f35a672b85420ac54e5fbfb8de259764721ef2c95c1efb69f87d25674717c03c7d34aa2af34b8a911245acb06ec0fb1a27f04bab56753fe',
    'CV Karya Bata Mandiri',
    'CONTRACTOR',
    TRUE
  )
ON CONFLICT (id) DO UPDATE SET
  full_name = EXCLUDED.full_name,
  email = EXCLUDED.email,
  password_hash = EXCLUDED.password_hash,
  company_name = EXCLUDED.company_name,
  role = EXCLUDED.role,
  is_demo_account = EXCLUDED.is_demo_account;

-- Backfill: pastikan setiap pemilik proyek eksisting juga tercatat sebagai PM di project_members
INSERT INTO project_members (project_id, user_id, member_role, stakeholder_id)
SELECT id, owner_user_id, 'PM', NULL
FROM projects
ON CONFLICT (project_id, user_id) DO NOTHING;

-- 4. Pastikan RLS aktif & hak akses anon/authenticated dicabut untuk tabel baru
ALTER TABLE public.project_members ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE public.project_members FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE public.project_members FROM authenticated;
  END IF;
END
$$;

COMMIT;
