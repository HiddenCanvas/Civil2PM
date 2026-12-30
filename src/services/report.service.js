import { query, withTransaction } from '../config/db.js';
import { AppError } from '../utils/apiResponse.js';
import { diffDaysUtc } from '../utils/dateUtc.js';
import { invokeToolCall } from './llmAdapter.service.js';
import { recordAgentLog } from '../tools/handlers.js';

function formatRupiah(amount) {
  return `Rp ${Math.round(Number(amount) || 0).toLocaleString('id-ID')}`;
}

export function buildFallbackReportMarkdown({ project, metrics, tasks, recentIncidents }) {
  const activeTasks = tasks.filter((t) => t.status === 'IN_PROGRESS' || t.status === 'DELAYED');
  const activeLines =
    activeTasks.length > 0
      ? activeTasks
          .map(
            (t) =>
              `  - **${t.title}** (${t.status}, progres ${t.progress_pct}%, jadwal ${t.start_date} s.d. ${t.end_date})`
          )
          .join('\n')
      : '  - Tidak ada fase yang sedang berjalan saat ini.';

  const incidentLines =
    recentIncidents.length > 0
      ? recentIncidents
          .slice(0, 3)
          .map(
            (inc) =>
              `  - **${inc.task_title}:** ${inc.reason_summary} (mundur ${inc.delay_days} hari, risiko biaya ${formatRupiah(
                inc.estimated_cost_impact || inc.direct_task_cost_risk
              )}, status approval: ${inc.approval_status || 'N/A'})`
          )
          .join('\n')
      : '  - Tidak ada kendala atau keterlambatan aktif yang tercatat.';

  const targetNote =
    project.target_end_date && metrics.planned_end_date
      ? metrics.days_over_target > 0
        ? `Estimasi selesai **${metrics.planned_end_date}** (melewati target kontrak ${project.target_end_date} sebesar **${metrics.days_over_target} hari**).`
        : `Estimasi selesai **${metrics.planned_end_date}** (masih dalam batas target kontrak ${project.target_end_date}).`
      : `Estimasi selesai saat ini: **${metrics.planned_end_date || 'Belum terjadwal'}**.`;

  return [
    `### Ringkasan Eksekutif — ${project.name}`,
    '',
    `- **Tipe & Spesifikasi:** ${project.project_type_label} — ${project.unit_spec}`,
    `- **Progres Keseluruhan:** **${metrics.overall_progress_pct.toFixed(2)}%** (${metrics.completed_count} selesai, ${metrics.in_progress_count} berjalan, ${metrics.delayed_count} terlambat, ${metrics.not_started_count} belum dimulai)`,
    `- **Status Jadwal:** ${targetNote}`,
    `- **Antrean Persetujuan (HITL):** ${metrics.pending_approval_count} usulan menunggu tinjauan PM.`,
    '',
    '#### Fase Aktif & Prioritas Lapangan',
    activeLines,
    '',
    '#### Risiko & Kendala Terkini',
    incidentLines,
  ].join('\n');
}

export async function generateStatusReport(projectId, userId) {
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
  const project = projRes.rows[0];

  const [tasksRes, incidentsRes, pendingRes] = await Promise.all([
    query(
      `SELECT id, phase_order, title, start_date, duration_days, end_date, progress_pct, status
       FROM v_tasks_schedule
       WHERE project_id = $1
       ORDER BY phase_order ASC`,
      [projectId]
    ),
    query(
      `SELECT task_title, reason_summary, delay_days, urgency_level, direct_task_cost_risk, estimated_cost_impact, approval_status
       FROM v_incident_impacts
       WHERE project_id = $1
       ORDER BY created_at DESC
       LIMIT 5`,
      [projectId]
    ),
    query(
      `SELECT COUNT(*)::INT AS count
       FROM pending_approvals pa
       JOIN agent_runs ar ON ar.id = pa.run_id
       WHERE ar.project_id = $1 AND pa.status = 'PENDING'`,
      [projectId]
    ),
  ]);

  const tasks = tasksRes.rows;
  let notStartedCount = 0;
  let inProgressCount = 0;
  let delayedCount = 0;
  let completedCount = 0;
  let progressSum = 0;
  let plannedEndDate = null;

  for (const t of tasks) {
    if (t.status === 'NOT_STARTED') notStartedCount += 1;
    else if (t.status === 'IN_PROGRESS') inProgressCount += 1;
    else if (t.status === 'DELAYED') delayedCount += 1;
    else if (t.status === 'COMPLETED') completedCount += 1;

    progressSum += Number(t.progress_pct || 0);
    if (!plannedEndDate || t.end_date > plannedEndDate) {
      plannedEndDate = t.end_date;
    }
  }

  const totalTasks = tasks.length;
  const overallProgressPct =
    totalTasks > 0 ? Number((progressSum / totalTasks).toFixed(2)) : 0;
  const daysOverTarget =
    plannedEndDate && project.target_end_date
      ? Math.max(0, diffDaysUtc(project.target_end_date, plannedEndDate))
      : 0;

  const metrics = {
    total_tasks: totalTasks,
    not_started_count: notStartedCount,
    in_progress_count: inProgressCount,
    delayed_count: delayedCount,
    completed_count: completedCount,
    overall_progress_pct: overallProgressPct,
    planned_end_date: plannedEndDate,
    days_over_target: daysOverTarget,
    pending_approval_count: pendingRes.rows[0]?.count ?? 0,
  };

  // Buat agent_runs untuk pencatatan audit
  const runRes = await query(
    `INSERT INTO agent_runs (project_id, trigger_type, trigger_input, status)
     VALUES ($1, 'REPORT', 'Generate executive status report from live database metrics', 'RUNNING')
     RETURNING id`,
    [projectId]
  );
  const runId = runRes.rows[0].id;

  const start = Date.now();
  let summaryMarkdown;
  let generatedBy = 'AI_AGENT';
  let llmMeta = { provider: null, model: null, failoverUsed: false, fallbackReason: null };

  try {
    const systemPrompt = [
      'Anda adalah Project Control Officer AI (Civil2PM Agent) untuk proyek konstruksi.',
      'Susun laporan status eksekutif yang ringkas, profesional, dan faktual dalam Bahasa Indonesia (format Markdown).',
      'ATURAN KETAT: Gunakan PERSIS angka metrik, tanggal, dan biaya yang diberikan. JANGAN mengarang angka atau mencantumkan email/nomor kontak pribadi.',
      'Selalu panggil tool generate_status_report.',
    ].join('\n');

    const userPrompt = JSON.stringify({
      project: {
        name: project.name,
        type: project.project_type_label,
        unit_spec: project.unit_spec,
        start_date: project.start_date,
        target_end_date: project.target_end_date,
        daily_operational_cost: Number(project.daily_operational_cost),
      },
      metrics,
      tasks: tasks.map((t) => ({
        phase_order: t.phase_order,
        title: t.title,
        start_date: t.start_date,
        end_date: t.end_date,
        progress_pct: t.progress_pct,
        status: t.status,
      })),
      recent_incidents: incidentsRes.rows,
    });

    const llmResult = await invokeToolCall({
      systemPrompt,
      userPrompt,
      toolName: 'generate_status_report',
      temperature: 0.25,
    });

    summaryMarkdown = llmResult.args.summary_markdown;
    generatedBy = 'AI_AGENT';
    llmMeta = {
      provider: llmResult.provider,
      model: llmResult.model,
      failoverUsed: llmResult.failoverUsed,
      fallbackReason: llmResult.failoverReason,
    };
  } catch (err) {
    // Fallback template deterministik wajib agar laporan selalu tersedia (Section 4.11)
    summaryMarkdown = buildFallbackReportMarkdown({
      project,
      metrics,
      tasks,
      recentIncidents: incidentsRes.rows,
    });
    generatedBy = 'FALLBACK_TEMPLATE';
    llmMeta = {
      provider: 'fallback_template',
      model: 'deterministic-template-v1',
      failoverUsed: true,
      fallbackReason: err.message.slice(0, 180),
    };
  }

  const latencyMs = Date.now() - start;

  const report = await withTransaction(async (client) => {
    const repRes = await client.query(
      `INSERT INTO status_reports (
         run_id,
         summary_markdown,
         generated_by,
         not_started_count_snapshot,
         in_progress_count_snapshot,
         delayed_count_snapshot,
         completed_count_snapshot,
         overall_progress_pct_snapshot
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING *`,
      [
        runId,
        summaryMarkdown,
        generatedBy,
        notStartedCount,
        inProgressCount,
        delayedCount,
        completedCount,
        overallProgressPct,
      ]
    );

    await recordAgentLog(client, {
      runId,
      stepOrder: 1,
      toolName: 'generate_status_report',
      executionMode: 'AUTONOMOUS',
      summaryText:
        generatedBy === 'AI_AGENT'
          ? `Laporan eksekutif dihasilkan oleh ${llmMeta.provider} (${overallProgressPct}% progres).`
          : `Laporan eksekutif dihasilkan via Template Fallback deterministik (${overallProgressPct}% progres).`,
      payload: {
        generated_by: generatedBy,
        provider: llmMeta.provider,
        model: llmMeta.model,
        failover_used: llmMeta.failoverUsed,
        fallback_reason: llmMeta.fallbackReason,
        snapshot: {
          not_started: notStartedCount,
          in_progress: inProgressCount,
          delayed: delayedCount,
          completed: completedCount,
          overall_progress_pct: overallProgressPct,
        },
      },
      status: 'SUCCESS',
      latencyMs,
    });

    await client.query(
      `UPDATE agent_runs SET status = 'COMPLETED', finished_at = NOW() WHERE id = $1`,
      [runId]
    );

    return repRes.rows[0];
  });

  return {
    ...report,
    overall_progress_pct_snapshot: Number(report.overall_progress_pct_snapshot),
    meta: llmMeta,
  };
}
