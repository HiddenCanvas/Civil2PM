-- Civil2PM Agent — Data Sintetis Demo (sql/002_seed_demo.sql)
-- Studi Kasus: Klaster Melati Residence (5 Unit Tipe 45/90)
-- Idempoten: aman dijalankan ulang untuk mereset data demo (is_demo_seed = TRUE)

BEGIN;

-- 1. Bersihkan proyek demo lama milik akun demo (CASCADE ke seluruh tabel anak)
DELETE FROM projects
WHERE is_demo_seed = TRUE
  AND owner_user_id = '00000000-0000-4000-8000-000000000001';

-- 2. Pastikan proyek demo utama tersedia untuk akun Demo PM
INSERT INTO projects (
  id,
  owner_user_id,
  project_type_code,
  name,
  unit_spec,
  start_date,
  target_end_date,
  daily_operational_cost,
  special_constraints,
  auto_internal_alert,
  public_share_token,
  is_demo_seed
) VALUES (
  '11111111-1111-4111-8111-111111111101',
  '00000000-0000-4000-8000-000000000001',
  'PERUMAHAN',
  'Klaster Melati Residence',
  '5 Unit Tipe 45/90 (Blok A)',
  '2027-01-02',
  '2027-02-05',
  1500000.00,
  'Akses jalan klaster lebar 4 meter (truk material masuk bertahap); waspada hujan sore di awal Januari.',
  TRUE,
  'melati-residence-demo-2026',
  TRUE
);

-- 3. Master Stakeholders (1 Internal Telegram, 2 Eksternal Email)
INSERT INTO stakeholders (id, name, category, email, telegram_chat_id) VALUES
  (
    '22222222-2222-4222-8222-222222222201',
    'Budi Santoso',
    'INTERNAL',
    NULL,
    'DEMO_BUDI_TELEGRAM_ID'
  ),
  (
    '22222222-2222-4222-8222-222222222202',
    'CV Karya Bata',
    'EXTERNAL',
    'demo.karyabata@example.com',
    NULL
  ),
  (
    '22222222-2222-4222-8222-222222222203',
    'PT Atap Baja Nusantara',
    'EXTERNAL',
    'demo.atapbaja@example.com',
    NULL
  )
ON CONFLICT (id) DO UPDATE SET
  name = EXCLUDED.name,
  category = EXCLUDED.category,
  email = EXCLUDED.email,
  telegram_chat_id = EXCLUDED.telegram_chat_id;

-- 4. Relasi M:N project_stakeholders
INSERT INTO project_stakeholders (project_id, stakeholder_id, role_title, is_active) VALUES
  (
    '11111111-1111-4111-8111-111111111101',
    '22222222-2222-4222-8222-222222222201',
    'Pengawas Lapangan Internal',
    TRUE
  ),
  (
    '11111111-1111-4111-8111-111111111101',
    '22222222-2222-4222-8222-222222222202',
    'Subkontraktor Pasang Dinding',
    TRUE
  ),
  (
    '11111111-1111-4111-8111-111111111101',
    '22222222-2222-4222-8222-222222222203',
    'Supplier Rangka Atap Baja Ringan',
    TRUE
  );

-- 5. Lima Fase Kerja Berantai (Konvensi Inklusif: end_date = start_date + (duration_days - 1))
--    Galian (02-05 Jan) -> Pondasi (06-12 Jan) -> Pasang Bata (13-20 Jan) -> Rangka Atap (21-26 Jan) -> Finishing (27 Jan-02 Feb)
INSERT INTO tasks (
  id, project_id, stakeholder_id, phase_order, title, start_date, duration_days, progress_pct, status, version
) VALUES
  (
    '33333333-3333-4333-8333-333333333301',
    '11111111-1111-4111-8111-111111111101',
    '22222222-2222-4222-8222-222222222201',
    1,
    'Pekerjaan Galian & Pembersihan Lahan',
    '2027-01-02',
    4,
    100,
    'COMPLETED',
    1
  ),
  (
    '33333333-3333-4333-8333-333333333302',
    '11111111-1111-4111-8111-111111111101',
    '22222222-2222-4222-8222-222222222201',
    2,
    'Pekerjaan Pondasi & Sloof Blok A',
    '2027-01-06',
    7,
    45,
    'IN_PROGRESS',
    1
  ),
  (
    '33333333-3333-4333-8333-333333333303',
    '11111111-1111-4111-8111-111111111101',
    '22222222-2222-4222-8222-222222222202',
    3,
    'Pekerjaan Pasang Bata & Dinding',
    '2027-01-13',
    8,
    0,
    'NOT_STARTED',
    1
  ),
  (
    '33333333-3333-4333-8333-333333333304',
    '11111111-1111-4111-8111-111111111101',
    '22222222-2222-4222-8222-222222222203',
    4,
    'Pekerjaan Rangka Atap Baja Ringan',
    '2027-01-21',
    6,
    0,
    'NOT_STARTED',
    1
  ),
  (
    '33333333-3333-4333-8333-333333333305',
    '11111111-1111-4111-8111-111111111101',
    '22222222-2222-4222-8222-222222222201',
    5,
    'Pekerjaan Finishing, Plester & Cat',
    '2027-01-27',
    7,
    0,
    'NOT_STARTED',
    1
  );

-- 6. Relasi Ketergantungan DAG (Berantai 1 -> 2 -> 3 -> 4 -> 5)
INSERT INTO task_dependencies (task_id, depends_on_task_id) VALUES
  ('33333333-3333-4333-8333-333333333302', '33333333-3333-4333-8333-333333333301'),
  ('33333333-3333-4333-8333-333333333303', '33333333-3333-4333-8333-333333333302'),
  ('33333333-3333-4333-8333-333333333304', '33333333-3333-4333-8333-333333333303'),
  ('33333333-3333-4333-8333-333333333305', '33333333-3333-4333-8333-333333333304');

-- 7. Baseline Agent Run, Trace Log & Status Report untuk Demo Awal
INSERT INTO agent_runs (
  id, project_id, trigger_type, trigger_input, status, started_at, finished_at
) VALUES (
  '44444444-4444-4444-8444-444444444401',
  '11111111-1111-4111-8111-111111111101',
  'INITIATION',
  'Inisiasi proyek Klaster Melati Residence (5 Unit Tipe 45/90 Blok A) dengan 5 fase kerja berantai.',
  'COMPLETED',
  NOW() - INTERVAL '5 minutes',
  NOW() - INTERVAL '4 minutes'
);

INSERT INTO agent_logs (
  id, run_id, step_order, tool_name, execution_mode, summary_text, payload_json, status, latency_ms
) VALUES (
  '55555555-5555-4555-8555-555555555501',
  '44444444-4444-4444-8444-444444444401',
  1,
  'create_project_wbs',
  'AUTONOMOUS',
  'Menyusun 5 fase kerja berantai (Galian hingga Finishing) dengan validasi DAG bebas siklus.',
  '{"project_type":"PERUMAHAN","tasks_created":5,"dependencies_created":4,"dag_valid":true,"planned_end_date":"2027-02-02"}'::jsonb,
  'SUCCESS',
  412
);

INSERT INTO status_reports (
  id,
  run_id,
  summary_markdown,
  generated_by,
  not_started_count_snapshot,
  in_progress_count_snapshot,
  delayed_count_snapshot,
  completed_count_snapshot,
  overall_progress_pct_snapshot
) VALUES (
  '66666666-6666-4666-8666-666666666601',
  '44444444-4444-4444-8444-444444444401',
  E'### Ringkasan Eksekutif — Klaster Melati Residence\n\n- **Progres Keseluruhan:** 29.00% (1 fase selesai, 1 fase berjalan, 3 fase belum dimulai, 0 fase terlambat).\n- **Pencapaian Terkini:** Pekerjaan Galian & Pembersihan Lahan selesai 100% tepat waktu.\n- **Fokus Aktif:** Pekerjaan Pondasi & Sloof Blok A sedang berjalan (45%), dengan jadwal selesai 12 Januari 2027.\n- **Catatan Mitigasi:** Pantau intensitas hujan sore agar tidak memicu efek domino ke jadwal Subkontraktor Dinding (CV Karya Bata).',
  'FALLBACK_TEMPLATE',
  3,
  1,
  0,
  1,
  29.00
);

-- 8. Tautkan 4 Akun Demo Multi-Role (PM, SUPERVISOR, OWNER, CONTRACTOR) ke Klaster Melati Residence
INSERT INTO project_members (project_id, user_id, member_role, stakeholder_id)
VALUES
  (
    '11111111-1111-4111-8111-111111111101',
    '00000000-0000-4000-8000-000000000001',
    'PM',
    NULL
  ),
  (
    '11111111-1111-4111-8111-111111111101',
    '00000000-0000-4000-8000-000000000002',
    'SUPERVISOR',
    '22222222-2222-4222-8222-222222222201'
  ),
  (
    '11111111-1111-4111-8111-111111111101',
    '00000000-0000-4000-8000-000000000003',
    'OWNER',
    NULL
  ),
  (
    '11111111-1111-4111-8111-111111111101',
    '00000000-0000-4000-8000-000000000004',
    'CONTRACTOR',
    '22222222-2222-4222-8222-222222222202'
  )
ON CONFLICT (project_id, user_id) DO UPDATE SET
  member_role = EXCLUDED.member_role,
  stakeholder_id = EXCLUDED.stakeholder_id;

COMMIT;
