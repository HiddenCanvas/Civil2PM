-- Civil2PM Agent — Global User Account Management (Level Akun Global)
-- Menambahkan kolom is_active pada users untuk suspend/aktivasi akun global,
-- serta seed akun Administrator Sistem (admin@civil2pm.app, password: Civil2PM2026!).

BEGIN;

-- 1. Tambah kolom is_active untuk mengaktifkan / menonaktifkan akun secara global
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;

CREATE INDEX IF NOT EXISTS idx_users_role_active ON users (role, is_active, created_at DESC);

-- 2. Seed akun Demo Administrator Sistem (Password: Civil2PM2026!)
INSERT INTO users (id, full_name, email, password_hash, company_name, role, is_active, is_demo_account)
VALUES (
  '00000000-0000-4000-8000-000000000005',
  'Administrator Sistem',
  'admin@civil2pm.app',
  'scrypt$7f4a92c1e8b304d6a5c2198e3b70f14a$d153e503b9aed3346f35a672b85420ac54e5fbfb8de259764721ef2c95c1efb69f87d25674717c03c7d34aa2af34b8a911245acb06ec0fb1a27f04bab56753fe',
  'Civil2PM Platform Admin',
  'ADMIN',
  TRUE,
  TRUE
)
ON CONFLICT (id) DO UPDATE SET
  full_name = EXCLUDED.full_name,
  email = EXCLUDED.email,
  password_hash = EXCLUDED.password_hash,
  company_name = EXCLUDED.company_name,
  role = EXCLUDED.role,
  is_active = TRUE,
  is_demo_account = EXCLUDED.is_demo_account;

COMMIT;
