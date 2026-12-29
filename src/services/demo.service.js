import { withTransaction } from '../config/db.js';
import { env } from '../config/env.js';
import { DEMO_SEED } from '../data/demoSeedData.js';
import { AppError } from '../utils/apiResponse.js';

export async function resetDemoData() {
  if (!env.DEMO_MODE) {
    throw new AppError(
      403,
      'DEMO_MODE_DISABLED',
      'Reset data demo hanya tersedia ketika DEMO_MODE=true.'
    );
  }

  return withTransaction(async (client) => {
    await client.query('DELETE FROM projects WHERE is_demo_seed = TRUE');

    const p = DEMO_SEED.project;
    await client.query(
      `INSERT INTO projects (
         id, project_type_code, name, unit_spec, start_date, target_end_date,
         daily_operational_cost, special_constraints, auto_internal_alert,
         public_share_token, is_demo_seed
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        p.id,
        p.project_type_code,
        p.name,
        p.unit_spec,
        p.start_date,
        p.target_end_date,
        p.daily_operational_cost,
        p.special_constraints,
        p.auto_internal_alert,
        p.public_share_token,
        p.is_demo_seed,
      ]
    );

    for (const st of DEMO_SEED.stakeholders) {
      // Gunakan TELEGRAM_DEFAULT_CHAT_ID dari env bila tersedia untuk Pengawas Internal demo
      const telegramId =
        st.category === 'INTERNAL' && env.TELEGRAM_DEFAULT_CHAT_ID
          ? env.TELEGRAM_DEFAULT_CHAT_ID
          : st.telegram_chat_id;

      await client.query(
        `INSERT INTO stakeholders (id, name, category, email, telegram_chat_id)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (id) DO UPDATE SET
           name = EXCLUDED.name,
           category = EXCLUDED.category,
           email = EXCLUDED.email,
           telegram_chat_id = EXCLUDED.telegram_chat_id`,
        [st.id, st.name, st.category, st.email, telegramId]
      );

      await client.query(
        `INSERT INTO project_stakeholders (project_id, stakeholder_id, role_title, is_active)
         VALUES ($1, $2, $3, TRUE)`,
        [p.id, st.id, st.role_title]
      );
    }

    for (const t of DEMO_SEED.tasks) {
      await client.query(
        `INSERT INTO tasks (
           id, project_id, stakeholder_id, phase_order, title,
           start_date, duration_days, progress_pct, status, version
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 1)`,
        [
          t.id,
          p.id,
          t.stakeholder_id,
          t.phase_order,
          t.title,
          t.start_date,
          t.duration_days,
          t.progress_pct,
          t.status,
        ]
      );
    }

    for (const d of DEMO_SEED.dependencies) {
      await client.query(
        `INSERT INTO task_dependencies (task_id, depends_on_task_id)
         VALUES ($1, $2)`,
        [d.task_id, d.depends_on_task_id]
      );
    }

    const r = DEMO_SEED.agentRun;
    await client.query(
      `INSERT INTO agent_runs (id, project_id, trigger_type, trigger_input, status, started_at, finished_at)
       VALUES ($1, $2, $3, $4, $5, NOW() - INTERVAL '5 minutes', NOW() - INTERVAL '4 minutes')`,
      [r.id, p.id, r.trigger_type, r.trigger_input, r.status]
    );

    const log = DEMO_SEED.agentLog;
    await client.query(
      `INSERT INTO agent_logs (
         id, run_id, step_order, tool_name, execution_mode,
         summary_text, payload_json, status, latency_ms
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9)`,
      [
        log.id,
        r.id,
        log.step_order,
        log.tool_name,
        log.execution_mode,
        log.summary_text,
        JSON.stringify(log.payload_json),
        log.status,
        log.latency_ms,
      ]
    );

    const sr = DEMO_SEED.statusReport;
    await client.query(
      `INSERT INTO status_reports (
         id, run_id, summary_markdown, generated_by,
         not_started_count_snapshot, in_progress_count_snapshot,
         delayed_count_snapshot, completed_count_snapshot,
         overall_progress_pct_snapshot
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        sr.id,
        r.id,
        sr.summary_markdown,
        sr.generated_by,
        sr.not_started_count_snapshot,
        sr.in_progress_count_snapshot,
        sr.delayed_count_snapshot,
        sr.completed_count_snapshot,
        sr.overall_progress_pct_snapshot,
      ]
    );

    return {
      project_id: p.id,
      project_name: p.name,
      tasks_restored: DEMO_SEED.tasks.length,
      stakeholders_restored: DEMO_SEED.stakeholders.length,
      public_share_token: p.public_share_token,
    };
  });
}
