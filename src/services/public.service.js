import { query } from '../config/db.js';
import { AppError } from '../utils/apiResponse.js';
import { diffDaysUtc } from '../utils/dateUtc.js';
import { sanitizePublicStakeholder } from '../utils/redact.js';
import { computeCriticalPath } from './cascadeEngine.service.js';

export async function getPublicOwnerView(shareToken) {
  const projRes = await query(
    `SELECT
       p.id,
       p.project_type_code,
       pt.label AS project_type_label,
       p.name,
       p.unit_spec,
       p.start_date,
       p.target_end_date,
       p.special_constraints,
       p.updated_at
     FROM projects p
     JOIN project_types pt ON pt.code = p.project_type_code
     WHERE p.public_share_token = $1`,
    [shareToken]
  );

  if (projRes.rowCount === 0) {
    throw new AppError(404, 'OWNER_LINK_NOT_FOUND', 'Tautan pemantauan owner tidak ditemukan atau sudah diganti.');
  }

  const projectRow = projRes.rows[0];

  const [tasksRes, stakeholdersRes, latestReportRes] = await Promise.all([
    query(
      `SELECT
         v.id,
         v.phase_order,
         v.title,
         v.start_date,
         v.duration_days,
         v.end_date,
         v.progress_pct,
         v.status,
         s.name AS stakeholder_name,
         ps.role_title AS stakeholder_role
       FROM v_tasks_schedule v
       LEFT JOIN stakeholders s ON s.id = v.stakeholder_id
       LEFT JOIN project_stakeholders ps
         ON ps.project_id = v.project_id AND ps.stakeholder_id = v.stakeholder_id
       WHERE v.project_id = $1
       ORDER BY v.phase_order ASC, v.start_date ASC`,
      [projectRow.id]
    ),
    query(
      `SELECT
         s.id,
         s.name,
         s.category,
         ps.role_title,
         ps.is_active
       FROM project_stakeholders ps
       JOIN stakeholders s ON s.id = ps.stakeholder_id
       WHERE ps.project_id = $1 AND ps.is_active = TRUE
       ORDER BY s.category ASC, s.name ASC`,
      [projectRow.id]
    ),
    query(
      `SELECT
         sr.id,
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
      [projectRow.id]
    ),
  ]);

  const taskIds = tasksRes.rows.map((t) => t.id);
  let cpmByTask = new Map();
  if (taskIds.length > 0) {
    const depsRes = await query(
      `SELECT task_id, depends_on_task_id
       FROM task_dependencies
       WHERE task_id = ANY($1::uuid[])`,
      [taskIds]
    );
    try {
      cpmByTask = computeCriticalPath({ tasks: tasksRes.rows, dependencies: depsRes.rows }).byTaskId;
    } catch {
      cpmByTask = new Map();
    }
  }

  let notStartedCount = 0;
  let inProgressCount = 0;
  let delayedCount = 0;
  let completedCount = 0;
  let progressSum = 0;
  let plannedEndDate = null;

  const enrichedTasks = tasksRes.rows.map((t) => {
    if (t.status === 'NOT_STARTED') notStartedCount += 1;
    else if (t.status === 'IN_PROGRESS') inProgressCount += 1;
    else if (t.status === 'DELAYED') delayedCount += 1;
    else if (t.status === 'COMPLETED') completedCount += 1;

    progressSum += Number(t.progress_pct || 0);
    if (!plannedEndDate || t.end_date > plannedEndDate) {
      plannedEndDate = t.end_date;
    }

    const cpm = cpmByTask.get(String(t.id));
    return {
      ...t,
      is_critical: cpm ? cpm.is_critical : false,
      total_float_days: cpm ? cpm.total_float_days : 0,
    };
  });

  const totalTasks = enrichedTasks.length;
  const overallProgressPct =
    totalTasks > 0 ? Number((progressSum / totalTasks).toFixed(2)) : 0;
  const daysOverTarget =
    plannedEndDate && projectRow.target_end_date
      ? Math.max(0, diffDaysUtc(projectRow.target_end_date, plannedEndDate))
      : 0;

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
      name: projectRow.name,
      project_type_code: projectRow.project_type_code,
      project_type_label: projectRow.project_type_label,
      unit_spec: projectRow.unit_spec,
      start_date: projectRow.start_date,
      target_end_date: projectRow.target_end_date,
      planned_end_date: plannedEndDate,
      special_constraints: projectRow.special_constraints,
      updated_at: projectRow.updated_at,
    },
    metrics: {
      total_tasks: totalTasks,
      not_started_count: notStartedCount,
      in_progress_count: inProgressCount,
      delayed_count: delayedCount,
      completed_count: completedCount,
      overall_progress_pct: overallProgressPct,
      days_over_target: daysOverTarget,
      critical_task_count: enrichedTasks.filter((t) => t.is_critical).length,
    },
    tasks: enrichedTasks,
    stakeholders: stakeholdersRes.rows.map(sanitizePublicStakeholder),
    latest_status_report: latestReport,
  };
}
