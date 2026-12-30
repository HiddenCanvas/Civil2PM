import crypto from 'node:crypto';
import { query, withTransaction } from '../config/db.js';
import { env } from '../config/env.js';
import { AppError } from '../utils/apiResponse.js';
import { computeInclusiveEndDate, diffDaysUtc } from '../utils/dateUtc.js';
import { sanitizePublicStakeholder } from '../utils/redact.js';
import { computeCriticalPath } from './cascadeEngine.service.js';
import { recordAgentLog } from '../tools/handlers.js';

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
       CASE
         WHEN p.owner_user_id = $1 THEN 'PM'
         ELSE pm.member_role
       END AS my_role,
       pm.stakeholder_id AS my_stakeholder_id,
       COALESCE(ts.total_tasks, 0)::INT AS total_tasks,
       COALESCE(ts.completed_count, 0)::INT AS completed_count,
       COALESCE(ts.delayed_count, 0)::INT AS delayed_count,
       COALESCE(ts.overall_progress_pct, 0)::NUMERIC(5,2) AS overall_progress_pct,
       ts.planned_end_date,
       COALESCE(pa.pending_approval_count, 0)::INT AS pending_approval_count
     FROM projects p
     JOIN project_types pt ON pt.code = p.project_type_code
     LEFT JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = $1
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
     WHERE p.owner_user_id = $1 OR pm.user_id IS NOT NULL
     ORDER BY p.is_demo_seed DESC, p.created_at DESC
     LIMIT 50`,
    [userId]
  );

  return rows.map((row) => {
    const isPm = row.my_role === 'PM';
    const isContractor = row.my_role === 'CONTRACTOR';
    return {
      ...row,
      daily_operational_cost: isContractor ? null : Number(row.daily_operational_cost),
      overall_progress_pct: Number(row.overall_progress_pct),
      public_share_token: isPm ? row.public_share_token : null,
      public_owner_url: isPm ? buildPublicOwnerUrl(row.public_share_token) : null,
    };
  });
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

    await client.query(
      `INSERT INTO project_members (project_id, user_id, member_role, stakeholder_id)
       VALUES ($1, $2, 'PM', NULL)
       ON CONFLICT (project_id, user_id) DO NOTHING`,
      [project.id, userId]
    );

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
    `SELECT
       p.*,
       pt.label AS project_type_label,
       CASE
         WHEN p.owner_user_id = $2 THEN 'PM'
         ELSE pm.member_role
       END AS my_role,
       pm.stakeholder_id AS my_stakeholder_id
     FROM projects p
     JOIN project_types pt ON pt.code = p.project_type_code
     LEFT JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = $2
     WHERE p.id = $1 AND (p.owner_user_id = $2 OR pm.user_id IS NOT NULL)`,
    [projectId, userId]
  );

  if (projRes.rowCount === 0) {
    throw new AppError(404, 'PROJECT_NOT_FOUND', 'Proyek tidak ditemukan.');
  }

  const projectRow = projRes.rows[0];
  const memberRole = projectRow.my_role;
  const myStakeholderId = projectRow.my_stakeholder_id ?? null;
  const isPm = memberRole === 'PM';
  const isContractor = memberRole === 'CONTRACTOR';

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
  let depsRows = [];
  if (taskIds.length > 0) {
    const depsRes = await query(
      `SELECT task_id, depends_on_task_id
       FROM task_dependencies
       WHERE task_id = ANY($1::uuid[])`,
      [taskIds]
    );
    depsRows = depsRes.rows;
    for (const dep of depsRows) {
      if (!depsByTask.has(dep.task_id)) depsByTask.set(dep.task_id, []);
      depsByTask.get(dep.task_id).push(dep.depends_on_task_id);
    }
  }

  let cpmByTask = new Map();
  try {
    cpmByTask = computeCriticalPath({ tasks: tasksRes.rows, dependencies: depsRows }).byTaskId;
  } catch {
    cpmByTask = new Map();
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

    const cpm = cpmByTask.get(String(t.id));

    return {
      ...t,
      depends_on_ids: depsByTask.get(t.id) || [],
      is_critical: cpm ? cpm.is_critical : false,
      total_float_days: cpm ? cpm.total_float_days : 0,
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

  // Proyeksi data aman sesuai peran (RBAC)
  const membersList = isPm ? await listProjectMembers(projectId, userId) : [];

  let contractorNotices = [];
  if (isContractor && myStakeholderId) {
    const noticesRes = await query(
      `SELECT
         pa.id AS approval_id,
         pa.status,
         pa.executed_at,
         pa.created_at,
         COALESCE(aed.final_subject, aed.proposed_subject) AS subject,
         COALESCE(aed.final_body, aed.proposed_body) AS body,
         aed.related_task_id,
         t.title AS related_task_title,
         aed.external_message_id,
         ca.response_status AS acknowledgment_status,
         ca.response_note AS acknowledgment_note,
         ca.responded_at AS acknowledged_at
       FROM approval_email_drafts aed
       JOIN pending_approvals pa ON pa.id = aed.approval_id
       JOIN agent_runs ar ON ar.id = pa.run_id
       LEFT JOIN tasks t ON t.id = aed.related_task_id
       LEFT JOIN contractor_acknowledgments ca ON ca.approval_id = pa.id
       WHERE ar.project_id = $1
         AND aed.stakeholder_id = $2
         AND pa.action_type = 'EXTERNAL_EMAIL'
         AND pa.status IN ('APPROVED', 'EDITED_APPROVED')
       ORDER BY COALESCE(pa.executed_at, pa.created_at) DESC
       LIMIT 20`,
      [projectId, myStakeholderId]
    );
    contractorNotices = noticesRes.rows;
  }

  const scopedTasks = isContractor
    ? tasks.filter((t) => myStakeholderId && t.stakeholder_id === myStakeholderId)
    : tasks;

  const scopedStakeholders = isPm
    ? stakeholdersRes.rows
    : isContractor
      ? stakeholdersRes.rows
          .filter((s) => myStakeholderId && s.id === myStakeholderId)
          .map(sanitizePublicStakeholder)
      : stakeholdersRes.rows.map(sanitizePublicStakeholder);

  const scopedIncidents = isContractor
    ? incidentsRes.rows
        .filter((inc) => scopedTasks.some((t) => t.id === inc.task_id))
        .map((inc) => ({
          incident_id: inc.incident_id,
          task_id: inc.task_id,
          task_title: inc.task_title,
          reason_summary: inc.reason_summary,
          delay_days: inc.delay_days,
          urgency_level: inc.urgency_level,
          approval_status: inc.approval_status,
          created_at: inc.created_at,
        }))
    : incidentsRes.rows.map((inc) => ({
        ...inc,
        daily_operational_cost: Number(inc.daily_operational_cost),
        direct_task_cost_risk: Number(inc.direct_task_cost_risk),
        estimated_cost_impact: Number(inc.estimated_cost_impact),
      }));

  const assignedProgressPct =
    scopedTasks.length > 0
      ? Number(
          (
            scopedTasks.reduce((acc, t) => acc + Number(t.progress_pct || 0), 0) /
            scopedTasks.length
          ).toFixed(2)
        )
      : 0;

  return {
    my_role: memberRole,
    my_stakeholder_id: myStakeholderId,
    project: {
      id: projectRow.id,
      project_type_code: projectRow.project_type_code,
      project_type_label: projectRow.project_type_label,
      name: projectRow.name,
      unit_spec: projectRow.unit_spec,
      start_date: projectRow.start_date,
      target_end_date: projectRow.target_end_date,
      daily_operational_cost: isContractor ? null : Number(projectRow.daily_operational_cost),
      special_constraints: projectRow.special_constraints,
      auto_internal_alert: isPm ? projectRow.auto_internal_alert : undefined,
      public_share_token: isPm ? projectRow.public_share_token : null,
      public_owner_url: isPm ? buildPublicOwnerUrl(projectRow.public_share_token) : null,
      is_demo_seed: projectRow.is_demo_seed,
      planned_end_date: plannedEndDate,
      created_at: projectRow.created_at,
      updated_at: projectRow.updated_at,
    },
    tasks: scopedTasks,
    stakeholders: scopedStakeholders,
    members: membersList,
    contractor_notices: contractorNotices,
    metrics: isContractor
      ? {
          total_tasks: totalTasks,
          assigned_task_count: scopedTasks.length,
          assigned_completed_count: scopedTasks.filter((t) => t.status === 'COMPLETED').length,
          assigned_delayed_count: scopedTasks.filter((t) => t.status === 'DELAYED').length,
          assigned_progress_pct: assignedProgressPct,
          pending_reschedule_count: scopedTasks.filter((t) => (t.ghost_shift_days || 0) > 0).length,
          planned_end_date: plannedEndDate,
          target_end_date: projectRow.target_end_date,
          overall_progress_pct: overallProgressPct,
        }
      : {
          total_tasks: totalTasks,
          not_started_count: notStartedCount,
          in_progress_count: inProgressCount,
          delayed_count: delayedCount,
          completed_count: completedCount,
          overall_progress_pct: overallProgressPct,
          planned_end_date: plannedEndDate,
          target_end_date: projectRow.target_end_date,
          days_over_target: daysOverTarget,
          critical_task_count: tasks.filter((t) => t.is_critical).length,
          pending_approval_count: pendingCountRes.rows[0]?.count ?? 0,
          active_cost_risk: Number(activeCostRisk.toFixed(2)),
        },
    latest_status_report: isContractor ? null : latestReport,
    recent_incidents: scopedIncidents,
  };
}

export async function listProjectMembers(projectId, userId) {
  const projCheck = await query(
    'SELECT id, owner_user_id FROM projects WHERE id = $1 AND owner_user_id = $2',
    [projectId, userId]
  );
  if (projCheck.rowCount === 0) {
    throw new AppError(404, 'PROJECT_NOT_FOUND', 'Proyek tidak ditemukan.');
  }

  const { rows } = await query(
    `SELECT
       pm.project_id,
       pm.user_id,
       pm.member_role,
       pm.stakeholder_id,
       pm.created_at,
       u.full_name,
       u.email,
       u.company_name,
       s.name AS stakeholder_name,
       (p.owner_user_id = pm.user_id) AS is_owner
     FROM project_members pm
     JOIN projects p ON p.id = pm.project_id
     JOIN users u ON u.id = pm.user_id
     LEFT JOIN stakeholders s ON s.id = pm.stakeholder_id
     WHERE pm.project_id = $1
     ORDER BY (p.owner_user_id = pm.user_id) DESC, pm.member_role ASC, u.full_name ASC`,
    [projectId]
  );

  return rows;
}

export async function upsertProjectMember(
  projectId,
  userId,
  { email, member_role, stakeholder_id = null }
) {
  return withTransaction(async (client) => {
    const projCheck = await client.query(
      'SELECT id, owner_user_id FROM projects WHERE id = $1 AND owner_user_id = $2',
      [projectId, userId]
    );
    if (projCheck.rowCount === 0) {
      throw new AppError(404, 'PROJECT_NOT_FOUND', 'Proyek tidak ditemukan.');
    }

    const normalizedEmail = email.trim().toLowerCase();
    const userRes = await client.query(
      'SELECT id, full_name, email, company_name, role FROM users WHERE email = $1',
      [normalizedEmail]
    );
    if (userRes.rowCount === 0) {
      throw new AppError(
        404,
        'USER_NOT_FOUND',
        `Akun dengan email ${normalizedEmail} belum terdaftar. Minta anggota mendaftar di /register terlebih dahulu.`
      );
    }

    const targetUser = userRes.rows[0];
    if (targetUser.id === projCheck.rows[0].owner_user_id) {
      throw new AppError(
        400,
        'CANNOT_CHANGE_OWNER_ROLE',
        'Pemilik utama proyek selalu berperan sebagai PM.'
      );
    }

    if (stakeholder_id) {
      const stCheck = await client.query(
        'SELECT 1 FROM project_stakeholders WHERE project_id = $1 AND stakeholder_id = $2',
        [projectId, stakeholder_id]
      );
      if (stCheck.rowCount === 0) {
        throw new AppError(
          400,
          'INVALID_STAKEHOLDER',
          'Stakeholder tidak terdaftar pada proyek ini.'
        );
      }
    }

    await client.query(
      `INSERT INTO project_members (project_id, user_id, member_role, stakeholder_id)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (project_id, user_id) DO UPDATE SET
         member_role = EXCLUDED.member_role,
         stakeholder_id = EXCLUDED.stakeholder_id`,
      [projectId, targetUser.id, member_role, stakeholder_id ?? null]
    );

    return {
      project_id: projectId,
      user_id: targetUser.id,
      full_name: targetUser.full_name,
      email: targetUser.email,
      company_name: targetUser.company_name,
      member_role,
      stakeholder_id: stakeholder_id ?? null,
    };
  });
}

export async function removeProjectMember(projectId, userId, memberUserId) {
  const projCheck = await query(
    'SELECT id, owner_user_id FROM projects WHERE id = $1 AND owner_user_id = $2',
    [projectId, userId]
  );
  if (projCheck.rowCount === 0) {
    throw new AppError(404, 'PROJECT_NOT_FOUND', 'Proyek tidak ditemukan.');
  }

  if (projCheck.rows[0].owner_user_id === memberUserId) {
    throw new AppError(
      400,
      'CANNOT_REMOVE_OWNER',
      'Pemilik utama proyek tidak dapat dihapus dari keanggotaan proyek.'
    );
  }

  const { rowCount } = await query(
    'DELETE FROM project_members WHERE project_id = $1 AND user_id = $2',
    [projectId, memberUserId]
  );
  if (rowCount === 0) {
    throw new AppError(404, 'MEMBER_NOT_FOUND', 'Anggota proyek tidak ditemukan.');
  }

  return { removed: true, user_id: memberUserId };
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
         aed.external_message_id,
         ca.response_status AS acknowledgment_status,
         ca.response_note AS acknowledgment_note,
         ca.responded_at AS acknowledged_at,
         cu.full_name AS acknowledged_by_name
       FROM approval_email_drafts aed
       JOIN stakeholders s ON s.id = aed.stakeholder_id
       LEFT JOIN project_stakeholders ps
         ON ps.project_id = $2 AND ps.stakeholder_id = aed.stakeholder_id
       LEFT JOIN tasks t ON t.id = aed.related_task_id
       LEFT JOIN contractor_acknowledgments ca ON ca.approval_id = aed.approval_id
       LEFT JOIN users cu ON cu.id = ca.contractor_user_id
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

/**
 * Konfirmasi dua arah oleh Subkontraktor (CONTRACTOR) atas surat penyesuaian jadwal resmi
 * yang sudah disahkan PM (APPROVED / EDITED_APPROVED).
 */
export async function acknowledgeContractorNotice(
  projectId,
  userId,
  approvalId,
  { response_status, response_note = null }
) {
  return withTransaction(async (client) => {
    const memRes = await client.query(
      `SELECT pm.stakeholder_id, u.full_name AS contractor_name
       FROM project_members pm
       JOIN users u ON u.id = pm.user_id
       WHERE pm.project_id = $1
         AND pm.user_id = $2
         AND pm.member_role = 'CONTRACTOR'`,
      [projectId, userId]
    );
    if (memRes.rowCount === 0 || !memRes.rows[0].stakeholder_id) {
      throw new AppError(
        404,
        'PROJECT_NOT_FOUND',
        'Akses subkontraktor pada proyek ini tidak ditemukan.'
      );
    }

    const { stakeholder_id: myStakeholderId, contractor_name: contractorName } = memRes.rows[0];

    const noticeRes = await client.query(
      `SELECT
         pa.id,
         pa.run_id,
         pa.status,
         COALESCE(aed.final_subject, aed.proposed_subject) AS subject,
         s.name AS stakeholder_name
       FROM pending_approvals pa
       JOIN agent_runs ar ON ar.id = pa.run_id
       JOIN approval_email_drafts aed ON aed.approval_id = pa.id
       JOIN stakeholders s ON s.id = aed.stakeholder_id
       WHERE pa.id = $1
         AND ar.project_id = $2
         AND pa.action_type = 'EXTERNAL_EMAIL'
         AND pa.status IN ('APPROVED', 'EDITED_APPROVED')
         AND aed.stakeholder_id = $3`,
      [approvalId, projectId, myStakeholderId]
    );

    if (noticeRes.rowCount === 0) {
      throw new AppError(
        404,
        'NOTICE_NOT_FOUND',
        'Surat penyesuaian resmi tidak ditemukan atau bukan ditujukan untuk perusahaan Anda.'
      );
    }

    const notice = noticeRes.rows[0];
    const cleanNote = response_note?.trim() || null;

    const ackRes = await client.query(
      `INSERT INTO contractor_acknowledgments (
         approval_id, contractor_user_id, response_status, response_note, responded_at
       )
       VALUES ($1, $2, $3, $4, NOW())
       ON CONFLICT (approval_id) DO UPDATE SET
         contractor_user_id = EXCLUDED.contractor_user_id,
         response_status = EXCLUDED.response_status,
         response_note = EXCLUDED.response_note,
         responded_at = NOW()
       RETURNING approval_id, response_status, response_note, responded_at`,
      [approvalId, userId, response_status, cleanNote]
    );

    // Catat ke agent_logs agar PM melihat respon subkontraktor di Agent Execution Trace
    const runRes = await client.query(
      `INSERT INTO agent_runs (project_id, trigger_type, trigger_input, status, finished_at)
       VALUES ($1, 'APPROVAL_EXECUTION', $2, 'COMPLETED', NOW())
       RETURNING id`,
      [
        projectId,
        `Respon subkontraktor (${notice.stakeholder_name}): ${response_status}`,
      ]
    );

    await recordAgentLog(client, {
      runId: runRes.rows[0].id,
      stepOrder: 1,
      toolName: 'contractor_acknowledgment',
      executionMode: 'AUTONOMOUS',
      summaryText:
        response_status === 'CONFIRMED'
          ? `${notice.stakeholder_name} (${contractorName}) mengonfirmasi sanggup mengikuti penyesuaian jadwal.`
          : `${notice.stakeholder_name} (${contractorName}) meminta diskusi lanjut terkait penyesuaian jadwal.`,
      payload: {
        approval_id: approvalId,
        stakeholder_name: notice.stakeholder_name,
        subject: notice.subject,
        response_status,
        response_note: cleanNote,
      },
      status: 'SUCCESS',
      latencyMs: 1,
    });

    return ackRes.rows[0];
  });
}
