-- Civil2PM Agent — Schema 3NF Final (sql/001_schema.sql)
-- Engine: PostgreSQL 15+ (Supabase / Neon DB)
-- Terkunci: 13 tabel 3NF + 6 fungsi trigger integritas/subtype + 2 SQL Views + 20 indeks

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- 1. project_types
CREATE TABLE IF NOT EXISTS project_types (
  code VARCHAR(30) PRIMARY KEY,
  label VARCHAR(80) NOT NULL UNIQUE
);

INSERT INTO project_types (code, label) VALUES
  ('PERUMAHAN', 'Perumahan / Klaster'),
  ('RENOVASI', 'Renovasi Bangunan'),
  ('RUKO', 'Ruko / Komersial'),
  ('INTERIOR', 'Interior & Fit-Out')
ON CONFLICT (code) DO NOTHING;

-- 2. projects
CREATE TABLE IF NOT EXISTS projects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_type_code VARCHAR(30) NOT NULL
    REFERENCES project_types(code) ON UPDATE CASCADE ON DELETE RESTRICT,
  name VARCHAR(150) NOT NULL,
  unit_spec VARCHAR(120) NOT NULL,
  start_date DATE NOT NULL,
  target_end_date DATE,
  daily_operational_cost NUMERIC(14,2) NOT NULL DEFAULT 0
    CHECK (daily_operational_cost >= 0),
  special_constraints TEXT,
  auto_internal_alert BOOLEAN NOT NULL DEFAULT TRUE,
  public_share_token VARCHAR(64) NOT NULL UNIQUE,
  is_demo_seed BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (target_end_date IS NULL OR target_end_date >= start_date)
);

DROP TRIGGER IF EXISTS trg_projects_updated_at ON projects;
CREATE TRIGGER trg_projects_updated_at
  BEFORE UPDATE ON projects
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 3. stakeholders
CREATE TABLE IF NOT EXISTS stakeholders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(120) NOT NULL,
  category VARCHAR(15) NOT NULL CHECK (category IN ('INTERNAL', 'EXTERNAL')),
  email VARCHAR(160),
  telegram_chat_id VARCHAR(64),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (email IS NOT NULL OR telegram_chat_id IS NOT NULL)
);

-- 4. project_stakeholders
CREATE TABLE IF NOT EXISTS project_stakeholders (
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  stakeholder_id UUID NOT NULL REFERENCES stakeholders(id) ON DELETE CASCADE,
  role_title VARCHAR(100) NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  PRIMARY KEY (project_id, stakeholder_id)
);

-- 5. tasks (TANPA end_date dan TANPA blocker_notes)
CREATE TABLE IF NOT EXISTS tasks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  stakeholder_id UUID,
  phase_order INTEGER NOT NULL CHECK (phase_order > 0),
  title VARCHAR(150) NOT NULL,
  start_date DATE NOT NULL,
  duration_days INTEGER NOT NULL CHECK (duration_days > 0),
  progress_pct SMALLINT NOT NULL DEFAULT 0
    CHECK (progress_pct BETWEEN 0 AND 100),
  status VARCHAR(20) NOT NULL DEFAULT 'NOT_STARTED'
    CHECK (status IN ('NOT_STARTED', 'IN_PROGRESS', 'DELAYED', 'COMPLETED')),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  FOREIGN KEY (project_id, stakeholder_id)
    REFERENCES project_stakeholders(project_id, stakeholder_id)
    ON DELETE SET NULL (stakeholder_id)
);

DROP TRIGGER IF EXISTS trg_tasks_updated_at ON tasks;
CREATE TRIGGER trg_tasks_updated_at
  BEFORE UPDATE ON tasks
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 6. task_dependencies (TANPA project_id)
CREATE TABLE IF NOT EXISTS task_dependencies (
  task_id UUID NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  depends_on_task_id UUID NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  PRIMARY KEY (task_id, depends_on_task_id),
  CHECK (task_id <> depends_on_task_id)
);

-- 7. agent_runs
CREATE TABLE IF NOT EXISTS agent_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  trigger_type VARCHAR(30) NOT NULL
    CHECK (trigger_type IN (
      'INITIATION', 'INCIDENT', 'READJUST', 'REPORT', 'APPROVAL_EXECUTION'
    )),
  trigger_input TEXT,
  status VARCHAR(20) NOT NULL DEFAULT 'RUNNING'
    CHECK (status IN ('RUNNING', 'COMPLETED', 'PAUSED_HITL', 'FAILED')),
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ,
  CHECK (finished_at IS NULL OR finished_at >= started_at)
);

-- 8. incident_reports (TANPA project_id, raw_input, atau estimated_cost_impact)
CREATE TABLE IF NOT EXISTS incident_reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id UUID NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  task_id UUID NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  reason_summary VARCHAR(255) NOT NULL,
  delay_days INTEGER NOT NULL CHECK (delay_days >= 0),
  urgency_level VARCHAR(15) NOT NULL DEFAULT 'MEDIUM'
    CHECK (urgency_level IN ('LOW', 'MEDIUM', 'HIGH')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 9. pending_approvals (TANPA project_id, JSONB payload, atau estimated_cost_impact)
CREATE TABLE IF NOT EXISTS pending_approvals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id UUID NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  action_type VARCHAR(30) NOT NULL
    CHECK (action_type IN ('SCHEDULE_RESYNC', 'EXTERNAL_EMAIL')),
  status VARCHAR(20) NOT NULL DEFAULT 'PENDING'
    CHECK (status IN (
      'PENDING', 'EXECUTING', 'APPROVED', 'EDITED_APPROVED', 'REJECTED', 'FAILED'
    )),
  decision_note TEXT,
  idempotency_key VARCHAR(120) NOT NULL UNIQUE,
  execution_error TEXT,
  decided_at TIMESTAMPTZ,
  executed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 10. approval_schedule_items (Subtype SCHEDULE_RESYNC)
CREATE TABLE IF NOT EXISTS approval_schedule_items (
  approval_id UUID NOT NULL REFERENCES pending_approvals(id) ON DELETE CASCADE,
  task_id UUID NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  previous_start_date DATE NOT NULL,
  previous_duration_days INTEGER NOT NULL CHECK (previous_duration_days > 0),
  proposed_start_date DATE NOT NULL,
  proposed_duration_days INTEGER NOT NULL CHECK (proposed_duration_days > 0),
  final_start_date DATE,
  final_duration_days INTEGER
    CHECK (final_duration_days IS NULL OR final_duration_days > 0),
  PRIMARY KEY (approval_id, task_id),
  CHECK ((final_start_date IS NULL) = (final_duration_days IS NULL))
);

-- 11. approval_email_drafts (Subtype EXTERNAL_EMAIL)
CREATE TABLE IF NOT EXISTS approval_email_drafts (
  approval_id UUID PRIMARY KEY REFERENCES pending_approvals(id) ON DELETE CASCADE,
  stakeholder_id UUID NOT NULL REFERENCES stakeholders(id) ON DELETE RESTRICT,
  related_task_id UUID REFERENCES tasks(id) ON DELETE SET NULL,
  proposed_subject VARCHAR(140) NOT NULL,
  proposed_body TEXT NOT NULL,
  final_subject VARCHAR(140),
  final_body TEXT,
  external_message_id VARCHAR(160),
  CHECK ((final_subject IS NULL) = (final_body IS NULL))
);

-- 12. agent_logs (TANPA project_id)
CREATE TABLE IF NOT EXISTS agent_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id UUID NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  step_order SMALLINT NOT NULL CHECK (step_order > 0),
  tool_name VARCHAR(60) NOT NULL,
  execution_mode VARCHAR(20) NOT NULL
    CHECK (execution_mode IN (
      'AUTONOMOUS', 'READ_ONLY', 'GATED_HITL', 'EXECUTED_HITL', 'SYSTEM_ERROR'
    )),
  summary_text VARCHAR(255) NOT NULL,
  payload_json JSONB,
  status VARCHAR(20) NOT NULL CHECK (status IN ('SUCCESS', 'PAUSED', 'FAILED')),
  latency_ms INTEGER CHECK (latency_ms IS NULL OR latency_ms >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (run_id, step_order)
);

-- 13. status_reports (TANPA project_id, snapshot_metrics JSONB, atau total_tasks)
CREATE TABLE IF NOT EXISTS status_reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id UUID NOT NULL UNIQUE REFERENCES agent_runs(id) ON DELETE CASCADE,
  summary_markdown TEXT NOT NULL,
  generated_by VARCHAR(20) NOT NULL DEFAULT 'AI_AGENT'
    CHECK (generated_by IN ('AI_AGENT', 'FALLBACK_TEMPLATE')),
  not_started_count_snapshot INTEGER NOT NULL CHECK (not_started_count_snapshot >= 0),
  in_progress_count_snapshot INTEGER NOT NULL CHECK (in_progress_count_snapshot >= 0),
  delayed_count_snapshot INTEGER NOT NULL CHECK (delayed_count_snapshot >= 0),
  completed_count_snapshot INTEGER NOT NULL CHECK (completed_count_snapshot >= 0),
  overall_progress_pct_snapshot NUMERIC(5,2) NOT NULL
    CHECK (overall_progress_pct_snapshot BETWEEN 0 AND 100),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ==============================================================================
-- Trigger Integritas Lintas Proyek & Subtype (6 fungsi)
-- ==============================================================================

-- Trigger Function 1: project_id pada tasks immutable
CREATE OR REPLACE FUNCTION check_task_project_immutable()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.project_id IS DISTINCT FROM OLD.project_id THEN
    RAISE EXCEPTION 'project_id pada tasks tidak dapat diubah'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_tasks_project_immutable ON tasks;
CREATE TRIGGER trg_tasks_project_immutable
  BEFORE UPDATE OF project_id ON tasks
  FOR EACH ROW EXECUTE FUNCTION check_task_project_immutable();

-- Trigger Function 2: task_dependencies harus dalam satu proyek
CREATE OR REPLACE FUNCTION check_task_dep_same_project()
RETURNS TRIGGER AS $$
DECLARE
  v_task_project UUID;
  v_dep_project UUID;
BEGIN
  SELECT project_id INTO v_task_project FROM tasks WHERE id = NEW.task_id;
  SELECT project_id INTO v_dep_project FROM tasks WHERE id = NEW.depends_on_task_id;
  IF v_task_project IS DISTINCT FROM v_dep_project THEN
    RAISE EXCEPTION 'Ketergantungan lintas proyek tidak diizinkan (task=%, depends_on=%)',
      NEW.task_id, NEW.depends_on_task_id USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_task_dependencies_same_project ON task_dependencies;
CREATE TRIGGER trg_task_dependencies_same_project
  BEFORE INSERT OR UPDATE ON task_dependencies
  FOR EACH ROW EXECUTE FUNCTION check_task_dep_same_project();

-- Trigger Function 3: incident_reports harus satu proyek dengan agent_runs
CREATE OR REPLACE FUNCTION check_incident_same_project()
RETURNS TRIGGER AS $$
DECLARE
  v_run_project UUID;
  v_task_project UUID;
BEGIN
  SELECT project_id INTO v_run_project FROM agent_runs WHERE id = NEW.run_id;
  SELECT project_id INTO v_task_project FROM tasks WHERE id = NEW.task_id;
  IF v_run_project IS DISTINCT FROM v_task_project THEN
    RAISE EXCEPTION 'Task pada incident_reports harus satu proyek dengan agent_runs'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_incident_reports_same_project ON incident_reports;
CREATE TRIGGER trg_incident_reports_same_project
  BEFORE INSERT OR UPDATE ON incident_reports
  FOR EACH ROW EXECUTE FUNCTION check_incident_same_project();

-- Trigger Function 4: action_type pada pending_approvals immutable
CREATE OR REPLACE FUNCTION check_approval_action_type_immutable()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.action_type IS DISTINCT FROM OLD.action_type THEN
    RAISE EXCEPTION 'action_type pada pending_approvals tidak dapat diubah'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_approvals_action_type_immutable ON pending_approvals;
CREATE TRIGGER trg_approvals_action_type_immutable
  BEFORE UPDATE OF action_type ON pending_approvals
  FOR EACH ROW EXECUTE FUNCTION check_approval_action_type_immutable();

-- Trigger Function 5: validasi subtype & proyek approval_schedule_items
CREATE OR REPLACE FUNCTION check_approval_schedule_item()
RETURNS TRIGGER AS $$
DECLARE
  v_action_type VARCHAR(30);
  v_run_project UUID;
  v_task_project UUID;
BEGIN
  SELECT pa.action_type, ar.project_id INTO v_action_type, v_run_project
  FROM pending_approvals pa JOIN agent_runs ar ON ar.id = pa.run_id
  WHERE pa.id = NEW.approval_id;
  IF v_action_type IS DISTINCT FROM 'SCHEDULE_RESYNC' THEN
    RAISE EXCEPTION 'approval_schedule_items hanya untuk SCHEDULE_RESYNC (ditemukan: %)',
      v_action_type USING ERRCODE = '23514';
  END IF;
  SELECT project_id INTO v_task_project FROM tasks WHERE id = NEW.task_id;
  IF v_run_project IS DISTINCT FROM v_task_project THEN
    RAISE EXCEPTION 'Task pada approval_schedule_items berasal dari proyek berbeda'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_approval_schedule_items_validate ON approval_schedule_items;
CREATE TRIGGER trg_approval_schedule_items_validate
  BEFORE INSERT OR UPDATE ON approval_schedule_items
  FOR EACH ROW EXECUTE FUNCTION check_approval_schedule_item();

-- Trigger Function 6: validasi subtype, keanggotaan stakeholder, & proyek approval_email_drafts
CREATE OR REPLACE FUNCTION check_approval_email_draft()
RETURNS TRIGGER AS $$
DECLARE
  v_action_type VARCHAR(30);
  v_run_project UUID;
  v_is_member BOOLEAN;
  v_task_project UUID;
BEGIN
  SELECT pa.action_type, ar.project_id INTO v_action_type, v_run_project
  FROM pending_approvals pa JOIN agent_runs ar ON ar.id = pa.run_id
  WHERE pa.id = NEW.approval_id;
  IF v_action_type IS DISTINCT FROM 'EXTERNAL_EMAIL' THEN
    RAISE EXCEPTION 'approval_email_drafts hanya untuk EXTERNAL_EMAIL (ditemukan: %)',
      v_action_type USING ERRCODE = '23514';
  END IF;
  SELECT EXISTS (
    SELECT 1 FROM project_stakeholders ps
    WHERE ps.project_id = v_run_project AND ps.stakeholder_id = NEW.stakeholder_id
  ) INTO v_is_member;
  IF NOT v_is_member THEN
    RAISE EXCEPTION 'Stakeholder tujuan (%) tidak terdaftar pada proyek terkait',
      NEW.stakeholder_id USING ERRCODE = '23514';
  END IF;
  IF NEW.related_task_id IS NOT NULL THEN
    SELECT project_id INTO v_task_project FROM tasks WHERE id = NEW.related_task_id;
    IF v_run_project IS DISTINCT FROM v_task_project THEN
      RAISE EXCEPTION 'related_task_id (%) berasal dari proyek berbeda',
        NEW.related_task_id USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_approval_email_drafts_validate ON approval_email_drafts;
CREATE TRIGGER trg_approval_email_drafts_validate
  BEFORE INSERT OR UPDATE ON approval_email_drafts
  FOR EACH ROW EXECUTE FUNCTION check_approval_email_draft();

-- ==============================================================================
-- Strategi Indeks (B-Tree, Partial & Unique)
-- ==============================================================================
CREATE INDEX IF NOT EXISTS idx_projects_type_code ON projects (project_type_code);
CREATE INDEX IF NOT EXISTS idx_projects_created_at ON projects (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_stakeholders_category ON stakeholders (category);
CREATE INDEX IF NOT EXISTS idx_proj_stakeholders_stakeholder ON project_stakeholders (stakeholder_id);
CREATE INDEX IF NOT EXISTS idx_proj_stakeholders_active ON project_stakeholders (project_id)
  WHERE is_active = TRUE;
CREATE INDEX IF NOT EXISTS idx_tasks_project_phase ON tasks (project_id, phase_order);
CREATE INDEX IF NOT EXISTS idx_tasks_project_status ON tasks (project_id, status);
CREATE INDEX IF NOT EXISTS idx_tasks_project_stakeholder ON tasks (project_id, stakeholder_id)
  WHERE stakeholder_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_task_deps_depends_on ON task_dependencies (depends_on_task_id);
CREATE INDEX IF NOT EXISTS idx_agent_runs_project_started ON agent_runs (project_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_incidents_run ON incident_reports (run_id);
CREATE INDEX IF NOT EXISTS idx_incidents_task_created ON incident_reports (task_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS uq_approvals_one_resync_per_run ON pending_approvals (run_id)
  WHERE action_type = 'SCHEDULE_RESYNC';
CREATE INDEX IF NOT EXISTS idx_approvals_run_status ON pending_approvals (run_id, status);
CREATE INDEX IF NOT EXISTS idx_approvals_pending ON pending_approvals (created_at DESC)
  WHERE status = 'PENDING';
CREATE INDEX IF NOT EXISTS idx_asi_task ON approval_schedule_items (task_id);
CREATE INDEX IF NOT EXISTS idx_aed_stakeholder ON approval_email_drafts (stakeholder_id);
CREATE INDEX IF NOT EXISTS idx_aed_related_task ON approval_email_drafts (related_task_id)
  WHERE related_task_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_agent_logs_timeline ON agent_logs (created_at DESC, step_order ASC);
CREATE INDEX IF NOT EXISTS idx_status_reports_created ON status_reports (created_at DESC);

-- ==============================================================================
-- 2 SQL Views untuk kolom turunan tanpa mengorbankan 3NF
-- ==============================================================================
CREATE OR REPLACE VIEW v_tasks_schedule AS
SELECT
  t.id, t.project_id, t.stakeholder_id, t.phase_order, t.title,
  t.start_date, t.duration_days,
  (t.start_date + (t.duration_days - 1))::DATE AS end_date,
  t.progress_pct, t.status, t.version, t.created_at, t.updated_at
FROM tasks t;

CREATE OR REPLACE VIEW v_incident_impacts AS
WITH resync_summary AS (
  SELECT
    pa.run_id, pa.id AS approval_id, pa.status AS approval_status,
    COUNT(asi.task_id)::INTEGER AS affected_task_count,
    MAX(
      (asi.proposed_start_date + (asi.proposed_duration_days - 1))
      - (asi.previous_start_date + (asi.previous_duration_days - 1))
    )::INTEGER AS max_proposed_shift_days,
    MAX(
      (COALESCE(asi.final_start_date, asi.proposed_start_date)
        + (COALESCE(asi.final_duration_days, asi.proposed_duration_days) - 1))
      - (asi.previous_start_date + (asi.previous_duration_days - 1))
    )::INTEGER AS effective_shift_days
  FROM pending_approvals pa
  LEFT JOIN approval_schedule_items asi ON asi.approval_id = pa.id
  WHERE pa.action_type = 'SCHEDULE_RESYNC'
  GROUP BY pa.run_id, pa.id, pa.status
)
SELECT
  ir.id AS incident_id, ir.run_id, ar.project_id, ir.task_id,
  t.title AS task_title, ir.reason_summary, ir.delay_days, ir.urgency_level,
  p.daily_operational_cost,
  (ir.delay_days * p.daily_operational_cost)::NUMERIC(14,2) AS direct_task_cost_risk,
  rs.approval_id, rs.approval_status,
  COALESCE(rs.affected_task_count, 0) AS affected_task_count,
  COALESCE(rs.max_proposed_shift_days, 0) AS max_proposed_shift_days,
  (COALESCE(rs.effective_shift_days, 0) * p.daily_operational_cost)::NUMERIC(14,2)
    AS estimated_cost_impact,
  ir.created_at
FROM incident_reports ir
JOIN agent_runs ar ON ar.id = ir.run_id
JOIN projects p ON p.id = ar.project_id
JOIN tasks t ON t.id = ir.task_id
LEFT JOIN resync_summary rs ON rs.run_id = ir.run_id;

COMMIT;
