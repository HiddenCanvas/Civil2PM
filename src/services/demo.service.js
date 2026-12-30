import crypto from 'node:crypto';
import { withTransaction } from '../config/db.js';
import { env } from '../config/env.js';
import { DEMO_SEED } from '../data/demoSeedData.js';
import { AppError } from '../utils/apiResponse.js';
import { DEMO_USER_ID, DEMO_USERS } from './auth.service.js';
import { generateShareToken } from './project.service.js';

export async function resetDemoData(userId) {
  if (!env.DEMO_MODE) {
    throw new AppError(
      403,
      'DEMO_MODE_DISABLED',
      'Reset data demo hanya tersedia ketika DEMO_MODE=true.'
    );
  }

  const isCanonicalDemoUser = userId === DEMO_USER_ID;

  return withTransaction(async (client) => {
    // Hapus HANYA proyek demo milik user ini agar tidak mengganggu akun lain
    await client.query(
      'DELETE FROM projects WHERE is_demo_seed = TRUE AND owner_user_id = $1',
      [userId]
    );

    const p = DEMO_SEED.project;
    const projectId = isCanonicalDemoUser ? p.id : crypto.randomUUID();
    const shareToken = isCanonicalDemoUser ? p.public_share_token : generateShareToken();

    await client.query(
      `INSERT INTO projects (
         id, owner_user_id, project_type_code, name, unit_spec, start_date, target_end_date,
         daily_operational_cost, special_constraints, auto_internal_alert,
         public_share_token, is_demo_seed
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [
        projectId,
        userId,
        p.project_type_code,
        p.name,
        p.unit_spec,
        p.start_date,
        p.target_end_date,
        p.daily_operational_cost,
        p.special_constraints,
        p.auto_internal_alert,
        shareToken,
        true,
      ]
    );

    const stakeholderIdMap = new Map();
    for (const st of DEMO_SEED.stakeholders) {
      const telegramId =
        st.category === 'INTERNAL' && env.TELEGRAM_DEFAULT_CHAT_ID
          ? env.TELEGRAM_DEFAULT_CHAT_ID
          : st.telegram_chat_id;

      const stId = isCanonicalDemoUser ? st.id : crypto.randomUUID();
      stakeholderIdMap.set(st.id, stId);

      await client.query(
        `INSERT INTO stakeholders (id, name, category, email, telegram_chat_id)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (id) DO UPDATE SET
           name = EXCLUDED.name,
           category = EXCLUDED.category,
           email = EXCLUDED.email,
           telegram_chat_id = EXCLUDED.telegram_chat_id`,
        [stId, st.name, st.category, st.email, telegramId]
      );

      await client.query(
        `INSERT INTO project_stakeholders (project_id, stakeholder_id, role_title, is_active)
         VALUES ($1, $2, $3, TRUE)`,
        [projectId, stId, st.role_title]
      );
    }

    const taskIdMap = new Map();
    for (const t of DEMO_SEED.tasks) {
      const taskId = isCanonicalDemoUser ? t.id : crypto.randomUUID();
      taskIdMap.set(t.id, taskId);

      await client.query(
        `INSERT INTO tasks (
           id, project_id, stakeholder_id, phase_order, title,
           start_date, duration_days, progress_pct, status, version
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 1)`,
        [
          taskId,
          projectId,
          stakeholderIdMap.get(t.stakeholder_id) ?? null,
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
        [taskIdMap.get(d.task_id), taskIdMap.get(d.depends_on_task_id)]
      );
    }

    const r = DEMO_SEED.agentRun;
    const runId = isCanonicalDemoUser ? r.id : crypto.randomUUID();
    await client.query(
      `INSERT INTO agent_runs (id, project_id, trigger_type, trigger_input, status, started_at, finished_at)
       VALUES ($1, $2, $3, $4, $5, NOW() - INTERVAL '5 minutes', NOW() - INTERVAL '4 minutes')`,
      [runId, projectId, r.trigger_type, r.trigger_input, r.status]
    );

    const log = DEMO_SEED.agentLog;
    const logId = isCanonicalDemoUser ? log.id : crypto.randomUUID();
    await client.query(
      `INSERT INTO agent_logs (
         id, run_id, step_order, tool_name, execution_mode,
         summary_text, payload_json, status, latency_ms
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9)`,
      [
        logId,
        runId,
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
    const reportId = isCanonicalDemoUser ? sr.id : crypto.randomUUID();
    await client.query(
      `INSERT INTO status_reports (
         id, run_id, summary_markdown, generated_by,
         not_started_count_snapshot, in_progress_count_snapshot,
         delayed_count_snapshot, completed_count_snapshot,
         overall_progress_pct_snapshot
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        reportId,
        runId,
        sr.summary_markdown,
        sr.generated_by,
        sr.not_started_count_snapshot,
        sr.in_progress_count_snapshot,
        sr.delayed_count_snapshot,
        sr.completed_count_snapshot,
        sr.overall_progress_pct_snapshot,
      ]
    );

    // Tautkan kembali keanggotaan multi-role proyek demo
    await client.query(
      `INSERT INTO project_members (project_id, user_id, member_role, stakeholder_id)
       VALUES ($1, $2, 'PM', NULL)
       ON CONFLICT (project_id, user_id) DO NOTHING`,
      [projectId, userId]
    );

    if (isCanonicalDemoUser) {
      const demoLinks = [
        [DEMO_USERS.SUPERVISOR.id, 'SUPERVISOR', '22222222-2222-4222-8222-222222222201'],
        [DEMO_USERS.OWNER.id, 'OWNER', null],
        [DEMO_USERS.CONTRACTOR.id, 'CONTRACTOR', '22222222-2222-4222-8222-222222222202'],
      ];
      for (const [memberUserId, memberRole, stId] of demoLinks) {
        await client.query(
          `INSERT INTO project_members (project_id, user_id, member_role, stakeholder_id)
           SELECT $1, u.id, $3, $4
           FROM users u
           WHERE u.id = $2
           ON CONFLICT (project_id, user_id) DO UPDATE SET
             member_role = EXCLUDED.member_role,
             stakeholder_id = EXCLUDED.stakeholder_id`,
          [projectId, memberUserId, memberRole, stId]
        );
      }
    }

    return {
      project_id: projectId,
      project_name: p.name,
      tasks_restored: DEMO_SEED.tasks.length,
      stakeholders_restored: DEMO_SEED.stakeholders.length,
      public_share_token: shareToken,
    };
  });
}
