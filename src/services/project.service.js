import crypto from 'node:crypto';
import { query, withTransaction } from '../config/db.js';
import { env } from '../config/env.js';
import { AppError } from '../utils/apiResponse.js';
import { computeInclusiveEndDate, diffDaysUtc } from '../utils/dateUtc.js';

function buildPublicOwnerUrl(shareToken) {
  const base = env.APP_BASE_URL.replace(/\/+$/, '');
  return `${base}/owner/${shareToken}`;
}

export function generateShareToken() {
  return crypto.randomBytes(24).toString('hex');
}

export async function listProjectTypes() {
  const { rows } = await query('SELECT code, label FROM project_types ORDER BY code ASC');
  return rows;
}

export async function listProjects(userId) {
  const { rows } = await query(
    `SELECT
       p.id,
       p.owner_user_id,
       p.project_type_code,
       pt.label AS project_type_label,
       p.name,
       p.unit_spec,
       p.start_date,
       p.target_end_date,
       p.daily_operational_cost,
       p.special_constraints,
       p.auto_internal_alert,
       p.public_share_token,
       p.is_demo_seed,
       p.created_at,
       p.updated_at,
       COALESCE(ts.total_tasks, 0)::INT AS total_tasks,
       COALESCE(ts.completed_count, 0)::INT AS completed_count,
       COALESCE(ts.delayed_count, 0)::INT AS delayed_count,
       COALESCE(ts.overall_progress_pct, 0)::NUMERIC(5,2) AS overall_progress_pct,
       ts.planned_end_date,
       COALESCE(pa.pending_approval_count, 0)::INT AS pending_approval_count
     FROM projects p
     JOIN project_types pt ON pt.code = p.project_type_code
     LEFT JOIN (
       SELECT
         project_id,
         COUNT(*) AS total_tasks,
         COUNT(*) FILTER (WHERE status = 'COMPLETED') AS completed_count,
         COUNT(*) FILTER (WHERE status = 'DELAYED') AS delayed_count,
         ROUND(COALESCE(AVG(progress_pct), 0), 2) AS overall_progress_pct,
         MAX(end_date) AS planned_end_date
       FROM v_tasks_schedule
       GROUP BY project_id
     ) ts ON ts.project_id = p.id
     LEFT JOIN (
       SELECT
         ar.project_id,
         COUNT(*) AS pending_approval_count
       FROM pending_approvals papp
       JOIN agent_runs ar ON ar.id = papp.run_id
       WHERE papp.status = 'PENDING'
       GROUP BY ar.project_id
     ) pa ON pa.project_id = p.id
     WHERE p.owner_user_id = $1
     ORDER BY p.is_demo_seed DESC, p.created_at DESC
     LIMIT 50`,
    [userId]
  );

  return rows.map((row) => ({
    ...row,
    daily_operational_cost: Number(row.daily_operational_cost),
    overall_progress_pct: Number(row.overall_progress_pct),
    public_owner_url: buildPublicOwnerUrl(row.public_share_token),
  }));
}

export async function createProject(userId, payload) {
  return withTransaction(async (client) => {
    const typeRes = await client.query('SELECT code FROM project_types WHERE code = $1', [
      payload.project_type_code,
    ]);
    if (typeRes.rowCount === 0) {
      throw new AppError(
        400,
        'INVALID_PROJECT_TYPE',
        `Tipe proyek tidak valid: ${payload.project_type_code}`
      );
    }

    const shareToken = generateShareToken();
    const insertProject = await client.query(
      `INSERT INTO projects (
         owner_user_id, project_type_code, name, unit_spec, start_date, target_end_date,
         daily_operational_cost, special_constraints, auto_internal_alert, public_share_token
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING *`,
      [
        userId,
        payload.project_type_code,
        payload.name,
        payload.unit_spec,
        payload.start_date,
        payload.target_end_date ?? null,
        payload.daily_operational_cost ?? 0,
        payload.special_constraints ?? null,
        payload.auto_internal_alert ?? true,
        shareToken,
      ]
    );

    const project = insertProject.rows[0];

    if (Array.isArray(payload.stakeholders) && payload.stakeholders.length > 0) {
      for (const st of payload.stakeholders) {
        const stRes = await client.query(
          `INSERT INTO stakeholders (name, category, email, telegram_chat_id)
           VALUES ($1, $2, $3, $4)
           RETURNING id`,
          [st.name, st.category, st.email ?? null, st.telegram_chat_id ?? null]
        );
        await client.query(
          `INSERT INTO project_stakeholders (project_id, stakeholder_id, role_title, is_active)
           VALUES ($1, $2, $3, TRUE)`,
          [project.id, stRes.rows[0].id, st.role_title]
        );
      }
    }

    return {
      ...project,
      daily_operational_cost: Number(project.daily_operational_cost),
      public_owner_url: buildPublicOwnerUrl(project.public_share_token),
    };
  });
}

export async function getProjectWorkspace(projectId, userId) {
  const projRes = await query(
    `SELECT p.*, pt.label AS project_type_label
     FROM projects p
     JOIN project_types pt ON pt.code = p.project_type_code
     WHERE p.id = $1 AND p.owner_user_id = $2`,
    [projectId, userId]
  );

  if (projRes.rowCount === 0) {
    throw new AppError(404, 'PROJECT_NOT_FOUND', 'Proyek tidak ditemukan.');
  }

  const projectRow = projRes.rows[0];

  const [tasksRes, stakeholdersRes, pendingCountRes, ghostRes, incidentsRes, latestReportRes] =
    await Promise.all([
      query(
        `SELECT
           v.id,
           v.project_id,
           v.stakeholder_id,
           v.phase_order,
           v.title,
           v.start_date,
           v.duration_days,
           v.end_date,
           v.progress_pct,
           v.status,
           v.version,
           v.created_at,
           v.updated_at,
           s.name AS stakeholder_name,
           s.category AS stakeholder_category,
           ps.role_title AS stakeholder_role
         FROM v_tasks_schedule v
         LEFT JOIN stakeholders s ON s.id = v.stakeholder_id
         LEFT JOIN project_stakeholders ps
           ON ps.project_id = v.project_id AND ps.stakeholder_id = v.stakeholder_id
         WHERE v.project_id = $1
         ORDER BY v.phase_order ASC, v.start_date ASC, v.id ASC`,
        [projectId]
      ),
      query(
        `SELECT
           s.id,
           s.name,
           s.category,
           s.email,
           s.telegram_chat_id,
           s.created_at,
           ps.role_title,
           ps.is_active
         FROM project_stakeholders ps
         JOIN stakeholders s ON s.id = ps.stakeholder_id
         WHERE ps.project_id = $1
         ORDER BY s.category ASC, s.name ASC`,
        [projectId]
      ),
      query(
        `SELECT COUNT(*)::INT AS count
         FROM pending_approvals pa
         JOIN agent_runs ar ON ar.id = pa.run_id
         WHERE ar.project_id = $1 AND pa.status = 'PENDING'`,
        [projectId]
      ),
      query(
        `SELECT DISTINCT ON (asi.task_id)
           asi.task_id,
           asi.approval_id,
           asi.previous_start_date,
           asi.previous_duration_days,
           asi.proposed_start_date,
           asi.proposed_duration_days,
           (asi.proposed_start_date + (asi.proposed_duration_days - 1))::DATE AS proposed_end_date,
           pa.created_at
         FROM approval_schedule_items asi
         JOIN pending_approvals pa ON pa.id = asi.approval_id
         JOIN agent_runs ar ON ar.id = pa.run_id
         WHERE ar.project_id = $1
           AND pa.action_type = 'SCHEDULE_RESYNC'
           AND pa.status = 'PENDING'
         ORDER BY asi.task_id, pa.created_at DESC`,
        [projectId]
      ),
      query(
        `SELECT *
         FROM v_incident_impacts
         WHERE project_id = $1
         ORDER BY created_at DESC
         LIMIT 10`,
        [projectId]
      ),
      query(
        `SELECT
           sr.id,
           sr.run_id,
           sr.summary_markdown,
           sr.generated_by,
           sr.not_started_count_snapshot,
           sr.in_progress_count_snapshot,
           sr.delayed_count_snapshot,
           sr.completed_count_snapshot,
           sr.overall_progress_pct_snapshot,
           sr.created_at
         FROM status_reports sr
         JOIN agent_runs ar ON ar.id = sr.run_id
         WHERE ar.project_id = $1
         ORDER BY sr.created_at DESC
         LIMIT 1`,
        [projectId]
      ),
    ]);

  const taskIds = tasksRes.rows.map((t) => t.id);
  const depsByTask = new Map();
  if (taskIds.length > 0) {
    const depsRes = await query(
      `SELECT task_id, depends_on_task_id
       FROM task_dependencies
       WHERE task_id = ANY($1::uuid[])`,
      [taskIds]
    );
    for (const dep of depsRes.rows) {
      if (!depsByTask.has(dep.task_id)) depsByTask.set(dep.task_id, []);
      depsByTask.get(dep.task_id).push(dep.depends_on_task_id);
    }
  }

  const ghostByTask = new Map();
  for (const g of ghostRes.rows) {
    ghostByTask.set(g.task_id, g);
  }

  const latestIncidentByTask = new Map();
  for (const inc of incidentsRes.rows) {
    if (!latestIncidentByTask.has(inc.task_id)) {
      latestIncidentByTask.set(inc.task_id, {
        incident_id: inc.incident_id,
        reason_summary: inc.reason_summary,
        delay_days: inc.delay_days,
        urgency_level: inc.urgency_level,
        approval_status: inc.approval_status,
        created_at: inc.created_at,
      });
    }
  }

  let notStartedCount = 0;
  let inProgressCount = 0;
  let delayedCount = 0;
  let completedCount = 0;
  let progressSum = 0;
  let plannedEndDate = null;

  const tasks = tasksRes.rows.map((t) => {
    if (t.status === 'NOT_STARTED') notStartedCount += 1;
    else if (t.status === 'IN_PROGRESS') inProgressCount += 1;
    else if (t.status === 'DELAYED') delayedCount += 1;
    else if (t.status === 'COMPLETED') completedCount += 1;

    progressSum += Number(t.progress_pct || 0);
    if (!plannedEndDate || t.end_date > plannedEndDate) {
      plannedEndDate = t.end_date;
    }

    const ghost = ghostByTask.get(t.id);
    const ghostShiftDays = ghost
      ? diffDaysUtc(
          computeInclusiveEndDate(ghost.previous_start_date, ghost.previous_duration_days),
          ghost.proposed_end_date
        )
      : null;

    return {
      ...t,
      depends_on_ids: depsByTask.get(t.id) || [],
      ghost_approval_id: ghost?.approval_id ?? null,
      ghost_start_date: ghost?.proposed_start_date ?? null,
      ghost_duration_days: ghost?.proposed_duration_days ?? null,
      ghost_end_date: ghost?.proposed_end_date ?? null,
      ghost_shift_days: ghostShiftDays,
      latest_incident: latestIncidentByTask.get(t.id) ?? null,
    };
  });

  const totalTasks = tasks.length;
  const overallProgressPct =
    totalTasks > 0 ? Number((progressSum / totalTasks).toFixed(2)) : 0;

  const daysOverTarget =
    plannedEndDate && projectRow.target_end_date
      ? Math.max(0, diffDaysUtc(projectRow.target_end_date, plannedEndDate))
      : 0;

  const pendingIncidents = incidentsRes.rows.filter(
    (inc) => inc.approval_status === 'PENDING'
  );
  // Biaya operasional harian bersifat project-wide; ambil eksposur maksimum aktif agar tidak terganda
  const activeCostRisk = pendingIncidents.reduce(
    (max, inc) => Math.max(max, Number(inc.estimated_cost_impact || inc.direct_task_cost_risk || 0)),
    0
  );

  const latestReport = latestReportRes.rows[0]
    ? {
        ...latestReportRes.rows[0],
        overall_progress_pct_snapshot: Number(
          latestReportRes.rows[0].overall_progress_pct_snapshot
        ),
      }
    : null;

  return {
    project: {
      ...projectRow,
      daily_operational_cost: Number(projectRow.daily_operational_cost),
      planned_end_date: plannedEndDate,
      public_owner_url: buildPublicOwnerUrl(projectRow.public_share_token),
    },
    tasks,
    stakeholders: stakeholdersRes.rows,
    metrics: {
      total_tasks: totalTasks,
      not_started_count: notStartedCount,
      in_progress_count: inProgressCount,
      delayed_count: delayedCount,
      completed_count: completedCount,
      overall_progress_pct: overallProgressPct,
      planned_end_date: plannedEndDate,
      target_end_date: projectRow.target_end_date,
      days_over_target: daysOverTarget,
      pending_approval_count: pendingCountRes.rows[0]?.count ?? 0,
      active_cost_risk: Number(activeCostRisk.toFixed(2)),
    },
    latest_status_report: latestReport,
    recent_incidents: incidentsRes.rows.map((inc) => ({
      ...inc,
      daily_operational_cost: Number(inc.daily_operational_cost),
      direct_task_cost_risk: Number(inc.direct_task_cost_risk),
      estimated_cost_impact: Number(inc.estimated_cost_impact),
    })),
  };
}

export async function updateProject(projectId, userId, updates) {
  const allowedFields = [
    'name',
    'unit_spec',
    'start_date',
    'target_end_date',
    'daily_operational_cost',
    'special_constraints',
    'auto_internal_alert',
  ];

  const setClauses = [];
  const params = [];

  for (const field of allowedFields) {
    if (updates[field] !== undefined) {
      params.push(updates[field]);
      setClauses.push(`${field} = $${params.length}`);
    }
  }

  if (setClauses.length === 0) {
    throw new AppError(400, 'EMPTY_UPDATE', 'Tidak ada field yang diubah.');
  }

  params.push(projectId, userId);
  const { rows, rowCount } = await query(
    `UPDATE projects
     SET ${setClauses.join(', ')}
     WHERE id = $${params.length - 1} AND owner_user_id = $${params.length}
     RETURNING *`,
    params
  );

  if (rowCount === 0) {
    throw new AppError(404, 'PROJECT_NOT_FOUND', 'Proyek tidak ditemukan.');
  }

  const project = rows[0];
  return {
    ...project,
    daily_operational_cost: Number(project.daily_operational_cost),
    public_owner_url: buildPublicOwnerUrl(project.public_share_token),
  };
}

export async function deleteProject(projectId, userId) {
  const { rows, rowCount } = await query(
    `DELETE FROM projects
     WHERE id = $1 AND owner_user_id = $2
     RETURNING id, name`,
    [projectId, userId]
  );

  if (rowCount === 0) {
    throw new AppError(404, 'PROJECT_NOT_FOUND', 'Proyek tidak ditemukan.');
  }

  return rows[0];
}

export async function rotateShareToken(projectId, userId) {
  const nextToken = generateShareToken();
  const { rows, rowCount } = await query(
    `UPDATE projects
     SET public_share_token = $1
     WHERE id = $2 AND owner_user_id = $3
     RETURNING id, public_share_token, updated_at`,
    [nextToken, projectId, userId]
  );

  if (rowCount === 0) {
    throw new AppError(404, 'PROJECT_NOT_FOUND', 'Proyek tidak ditemukan.');
  }

  return {
    ...rows[0],
    public_owner_url: buildPublicOwnerUrl(rows[0].public_share_token),
  };
}

export async function listProjectApprovals(projectId, userId, { status = 'PENDING' } = {}) {
  const projCheck = await query(
    'SELECT id, daily_operational_cost FROM projects WHERE id = $1 AND owner_user_id = $2',
    [projectId, userId]
  );
  if (projCheck.rowCount === 0) {
    throw new AppError(404, 'PROJECT_NOT_FOUND', 'Proyek tidak ditemukan.');
  }

  const dailyCost = Number(projCheck.rows[0].daily_operational_cost || 0);

  const params = [projectId];
  let statusFilter = '';
  if (status && status !== 'ALL') {
    params.push(status);
    statusFilter = `AND pa.status = $${params.length}`;
  }

  const approvalsRes = await query(
    `SELECT
       pa.id,
       pa.run_id,
       pa.action_type,
       pa.status,
       pa.decision_note,
       pa.idempotency_key,
       pa.execution_error,
       pa.decided_at,
       pa.executed_at,
       pa.created_at,
       ar.trigger_type,
       ar.trigger_input
     FROM pending_approvals pa
     JOIN agent_runs ar ON ar.id = pa.run_id
     WHERE ar.project_id = $1 ${statusFilter}
     ORDER BY pa.created_at DESC
     LIMIT 50`,
    params
  );

  if (approvalsRes.rowCount === 0) {
    return [];
  }

  const approvalIds = approvalsRes.rows.map((r) => r.id);
  const runIds = [...new Set(approvalsRes.rows.map((r) => r.run_id))];

  const [scheduleItemsRes, emailDraftsRes, incidentsRes] = await Promise.all([
    query(
      `SELECT
         asi.approval_id,
         asi.task_id,
         t.title AS task_title,
         t.phase_order,
         t.status AS current_task_status,
         asi.previous_start_date,
         asi.previous_duration_days,
         (asi.previous_start_date + (asi.previous_duration_days - 1))::DATE AS previous_end_date,
         asi.proposed_start_date,
         asi.proposed_duration_days,
         (asi.proposed_start_date + (asi.proposed_duration_days - 1))::DATE AS proposed_end_date,
         asi.final_start_date,
         asi.final_duration_days,
         CASE
           WHEN asi.final_start_date IS NOT NULL AND asi.final_duration_days IS NOT NULL
           THEN (asi.final_start_date + (asi.final_duration_days - 1))::DATE
           ELSE NULL
         END AS final_end_date
       FROM approval_schedule_items asi
       JOIN tasks t ON t.id = asi.task_id
       WHERE asi.approval_id = ANY($1::uuid[])
       ORDER BY t.phase_order ASC, asi.previous_start_date ASC`,
      [approvalIds]
    ),
    query(
      `SELECT
         aed.approval_id,
         aed.stakeholder_id,
         s.name AS stakeholder_name,
         s.category AS stakeholder_category,
         s.email AS stakeholder_email,
         ps.role_title AS stakeholder_role,
         aed.related_task_id,
         t.title AS related_task_title,
         aed.proposed_subject,
         aed.proposed_body,
         aed.final_subject,
         aed.final_body,
         aed.external_message_id
       FROM approval_email_drafts aed
       JOIN stakeholders s ON s.id = aed.stakeholder_id
       LEFT JOIN project_stakeholders ps
         ON ps.project_id = $2 AND ps.stakeholder_id = aed.stakeholder_id
       LEFT JOIN tasks t ON t.id = aed.related_task_id
       WHERE aed.approval_id = ANY($1::uuid[])`,
      [approvalIds, projectId]
    ),
    query(
      `SELECT
         ir.id,
         ir.run_id,
         ir.task_id,
         t.title AS task_title,
         ir.reason_summary,
         ir.delay_days,
         ir.urgency_level,
         ir.created_at
       FROM incident_reports ir
       JOIN tasks t ON t.id = ir.task_id
       WHERE ir.run_id = ANY($1::uuid[])`,
      [runIds]
    ),
  ]);

  const scheduleMap = new Map();
  for (const item of scheduleItemsRes.rows) {
    if (!scheduleMap.has(item.approval_id)) scheduleMap.set(item.approval_id, []);
    const proposedShiftDays = diffDaysUtc(item.previous_end_date, item.proposed_end_date);
    const effectiveEnd = item.final_end_date || item.proposed_end_date;
    const effectiveShiftDays = diffDaysUtc(item.previous_end_date, effectiveEnd);
    scheduleMap.get(item.approval_id).push({
      ...item,
      proposed_shift_days: proposedShiftDays,
      effective_shift_days: effectiveShiftDays,
    });
  }

  const emailMap = new Map();
  for (const draft of emailDraftsRes.rows) {
    emailMap.set(draft.approval_id, draft);
  }

  const incidentByRun = new Map();
  for (const inc of incidentsRes.rows) {
    incidentByRun.set(inc.run_id, inc);
  }

  return approvalsRes.rows.map((approval) => {
    const incident = incidentByRun.get(approval.run_id) ?? null;

    if (approval.action_type === 'SCHEDULE_RESYNC') {
      const items = scheduleMap.get(approval.id) || [];
      const maxProposedShift = items.reduce(
        (max, it) => Math.max(max, it.proposed_shift_days),
        0
      );
      const maxEffectiveShift = items.reduce(
        (max, it) => Math.max(max, it.effective_shift_days),
        0
      );
      return {
        ...approval,
        incident,
        daily_operational_cost: dailyCost,
        max_proposed_shift_days: maxProposedShift,
        effective_shift_days: maxEffectiveShift,
        estimated_cost_impact: Number((Math.max(0, maxEffectiveShift) * dailyCost).toFixed(2)),
        schedule_items: items,
        email_draft: null,
      };
    }

    return {
      ...approval,
      incident,
      daily_operational_cost: dailyCost,
      schedule_items: null,
      email_draft: emailMap.get(approval.id) ?? null,
    };
  });
}

function encodeCursor(createdAt, id) {
  const iso = createdAt instanceof Date ? createdAt.toISOString() : String(createdAt);
  return Buffer.from(JSON.stringify({ created_at: iso, id }), 'utf8').toString('base64url');
}

function decodeCursor(cursorStr) {
  try {
    const parsed = JSON.parse(Buffer.from(cursorStr, 'base64url').toString('utf8'));
    if (!parsed || typeof parsed.created_at !== 'string' || typeof parsed.id !== 'string') {
      throw new Error('Cursor tidak lengkap');
    }
    if (Number.isNaN(Date.parse(parsed.created_at))) {
      throw new Error('Timestamp cursor tidak valid');
    }
    return parsed;
  } catch {
    throw new AppError(400, 'INVALID_CURSOR', 'Parameter cursor paginasi tidak valid.');
  }
}

export async function listProjectAgentLogs(projectId, userId, { cursor, limit = 30 } = {}) {
  const projCheck = await query(
    'SELECT id FROM projects WHERE id = $1 AND owner_user_id = $2',
    [projectId, userId]
  );
  if (projCheck.rowCount === 0) {
    throw new AppError(404, 'PROJECT_NOT_FOUND', 'Proyek tidak ditemukan.');
  }

  const safeLimit = Math.min(Math.max(Number(limit) || 30, 1), 100);
  const params = [projectId];
  let cursorClause = '';

  if (cursor) {
    const decoded = decodeCursor(cursor);
    params.push(decoded.created_at, decoded.id);
    cursorClause = `AND (al.created_at < $2::timestamptz OR (al.created_at = $2::timestamptz AND al.id < $3::uuid))`;
  }

  params.push(safeLimit + 1);
  const limitParam = `$${params.length}`;

  const { rows } = await query(
    `SELECT
       al.id,
       al.run_id,
       al.step_order,
       al.tool_name,
       al.execution_mode,
       al.summary_text,
       al.payload_json,
       al.status,
       al.latency_ms,
       al.created_at,
       ar.trigger_type,
       ar.status AS run_status
     FROM agent_logs al
     JOIN agent_runs ar ON ar.id = al.run_id
     WHERE ar.project_id = $1
       ${cursorClause}
     ORDER BY al.created_at DESC, al.id DESC
     LIMIT ${limitParam}`,
    params
  );

  const hasMore = rows.length > safeLimit;
  const items = hasMore ? rows.slice(0, safeLimit) : rows;
  const last = items[items.length - 1];
  const nextCursor = hasMore && last ? encodeCursor(last.created_at, last.id) : null;

  return {
    items,
    meta: {
      limit: safeLimit,
      has_more: hasMore,
      next_cursor: nextCursor,
    },
  };
}
