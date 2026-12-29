import { query, withTransaction } from '../config/db.js';
import { AppError } from '../utils/apiResponse.js';
import { computeInclusiveEndDate, diffDaysUtc } from '../utils/dateUtc.js';
import { redactString } from '../utils/redact.js';
import {
  computeSlippageCascade,
  validateDagAndTopoSort,
} from './cascadeEngine.service.js';
import { sendExternalEmail } from './notification.service.js';
import { recordAgentLog } from '../tools/handlers.js';

async function createExecutionAuditLog({
  projectId,
  triggerInput,
  toolName,
  executionMode = 'EXECUTED_HITL',
  summaryText,
  payload,
  status = 'SUCCESS',
  latencyMs = 0,
}) {
  const runStatus = status === 'FAILED' ? 'FAILED' : 'COMPLETED';
  const runRes = await query(
    `INSERT INTO agent_runs (project_id, trigger_type, trigger_input, status, finished_at)
     VALUES ($1, 'APPROVAL_EXECUTION', $2, $3, NOW())
     RETURNING id`,
    [projectId, triggerInput, runStatus]
  );

  await recordAgentLog(null, {
    runId: runRes.rows[0].id,
    stepOrder: 1,
    toolName,
    executionMode,
    summaryText,
    payload,
    status,
    latencyMs,
  });

  return runRes.rows[0].id;
}

/**
 * Pola Eksekusi Aman Approval Gate (Contract-Safe HITL):
 * 1. Klaim atomik singkat PENDING/FAILED -> EXECUTING (409 Conflict jika klik ganda).
 * 2. SCHEDULE_RESYNC dijalankan dalam 1 transaksi DB (hitung ulang cascade bila diedit PM).
 * 3. EXTERNAL_EMAIL dikirim di LUAR transaksi DB dengan AbortSignal.timeout(10000);
 *    bila gagal, status menjadi FAILED + execution_error agar PM bisa Retry tanpa kehilangan draf.
 */
export async function decideApproval(projectId, approvalId, payload) {
  const start = Date.now();
  const decision = payload.decision;
  const decisionNote = payload.decision_note?.trim() || null;

  // Jalur 1: REJECT
  if (decision === 'REJECT') {
    const rejRes = await query(
      `UPDATE pending_approvals
       SET status = 'REJECTED',
           decision_note = $1,
           decided_at = NOW(),
           execution_error = NULL
       WHERE id = $2
         AND status IN ('PENDING', 'FAILED')
         AND run_id IN (SELECT id FROM agent_runs WHERE project_id = $3)
       RETURNING *`,
      [decisionNote, approvalId, projectId]
    );

    if (rejRes.rowCount === 0) {
      throw new AppError(
        409,
        'APPROVAL_CONFLICT',
        'Kartu persetujuan tidak ditemukan atau sudah diputuskan sebelumnya.'
      );
    }

    const rejected = rejRes.rows[0];
    await createExecutionAuditLog({
      projectId,
      triggerInput: `PM menolak approval ${rejected.action_type} (${approvalId})`,
      toolName:
        rejected.action_type === 'SCHEDULE_RESYNC'
          ? 'propose_schedule_resync'
          : 'draft_external_notice',
      executionMode: 'EXECUTED_HITL',
      summaryText: `PM menolak usulan ${rejected.action_type}. Jadwal resmi & komunikasi eksternal tetap aman.`,
      payload: {
        approval_id: approvalId,
        action_type: rejected.action_type,
        decision: 'REJECT',
        decision_note: decisionNote,
      },
      status: 'SUCCESS',
      latencyMs: Date.now() - start,
    });

    return { approval: rejected, executed: false };
  }

  // Jalur 2: APPROVE / EDIT_APPROVE -> Klaim atomik singkat (PENDING/FAILED -> EXECUTING)
  const claimRes = await query(
    `UPDATE pending_approvals
     SET status = 'EXECUTING',
         decision_note = $1,
         decided_at = NOW(),
         execution_error = NULL
     WHERE id = $2
       AND status IN ('PENDING', 'FAILED')
       AND run_id IN (SELECT id FROM agent_runs WHERE project_id = $3)
     RETURNING *`,
    [decisionNote, approvalId, projectId]
  );

  if (claimRes.rowCount === 0) {
    throw new AppError(
      409,
      'APPROVAL_CONFLICT',
      'Kartu persetujuan sedang dieksekusi, sudah disetujui, atau tidak ditemukan.'
    );
  }

  const claimed = claimRes.rows[0];
  const targetFinalStatus = decision === 'EDIT_APPROVE' ? 'EDITED_APPROVED' : 'APPROVED';

  // Cabang A: SCHEDULE_RESYNC (dalam 1 transaksi DB)
  if (claimed.action_type === 'SCHEDULE_RESYNC') {
    try {
      const txResult = await withTransaction(async (client) => {
        const projRes = await client.query(
          'SELECT id, daily_operational_cost FROM projects WHERE id = $1',
          [projectId]
        );
        const dailyCost = Number(projRes.rows[0]?.daily_operational_cost || 0);

        const itemsRes = await client.query(
          `SELECT *
           FROM approval_schedule_items
           WHERE approval_id = $1`,
          [approvalId]
        );
        if (itemsRes.rowCount === 0) {
          throw new AppError(
            400,
            'EMPTY_SCHEDULE_ITEMS',
            'Tidak ada item revisi jadwal pada kartu persetujuan ini.'
          );
        }

        const incRes = await client.query(
          `SELECT task_id, delay_days
           FROM incident_reports
           WHERE run_id = $1
           ORDER BY created_at DESC
           LIMIT 1`,
          [claimed.run_id]
        );
        const linkedIncident = incRes.rows[0] || null;

        // Kunci seluruh task proyek agar mutasi jadwal + versi konsisten
        const tasksRes = await client.query(
          `SELECT id, project_id, stakeholder_id, phase_order, title, start_date, duration_days, progress_pct, status, version
           FROM tasks
           WHERE project_id = $1
           ORDER BY phase_order ASC
           FOR UPDATE`,
          [projectId]
        );
        const projectTasks = tasksRes.rows;
        const taskIds = projectTasks.map((t) => t.id);

        const depsRes = await client.query(
          `SELECT task_id, depends_on_task_id
           FROM task_dependencies
           WHERE task_id = ANY($1::uuid[])`,
          [taskIds]
        );
        const projectDeps = depsRes.rows;

        const existingItemByTask = new Map(itemsRes.rows.map((it) => [it.task_id, it]));
        // Peta final per task_id -> { final_start_date, final_duration_days }
        const finalByTask = new Map();

        if (decision === 'EDIT_APPROVE' && payload.edited_delay_days !== undefined) {
          if (!linkedIncident) {
            throw new AppError(
              400,
              'NO_LINKED_INCIDENT',
              'Tidak ditemukan insiden akar untuk menghitung ulang edited_delay_days.'
            );
          }

          // Gunakan baseline previous_* dari kartu approval untuk task terkait agar hitungan ulang akurat
          const baselineTasks = projectTasks.map((t) => {
            const it = existingItemByTask.get(t.id);
            if (!it) return t;
            return {
              ...t,
              start_date: it.previous_start_date,
              duration_days: it.previous_duration_days,
            };
          });

          const recomputed = computeSlippageCascade({
            tasks: baselineTasks,
            dependencies: projectDeps,
            delayedTaskId: linkedIncident.task_id,
            delayDays: payload.edited_delay_days,
            dailyOperationalCost: dailyCost,
          });

          const affectedById = new Map(recomputed.affected_tasks.map((a) => [a.task_id, a]));
          for (const it of itemsRes.rows) {
            const rec = affectedById.get(it.task_id);
            if (rec) {
              finalByTask.set(it.task_id, {
                final_start_date: rec.proposed_start_date,
                final_duration_days: rec.proposed_duration_days,
              });
            } else {
              // Bila delay dikurangi sehingga task ini tidak lagi bergeser (terserap slack / delay=0)
              finalByTask.set(it.task_id, {
                final_start_date: it.previous_start_date,
                final_duration_days: it.previous_duration_days,
              });
            }
          }
        } else if (
          decision === 'EDIT_APPROVE' &&
          Array.isArray(payload.edited_items) &&
          payload.edited_items.length > 0
        ) {
          const overrideMap = new Map(payload.edited_items.map((e) => [e.task_id, e]));
          for (const it of itemsRes.rows) {
            const ov = overrideMap.get(it.task_id);
            finalByTask.set(it.task_id, {
              final_start_date: ov?.final_start_date ?? it.proposed_start_date,
              final_duration_days: ov?.final_duration_days ?? it.proposed_duration_days,
            });
          }
        } else {
          for (const it of itemsRes.rows) {
            finalByTask.set(it.task_id, {
              final_start_date: it.proposed_start_date,
              final_duration_days: it.proposed_duration_days,
            });
          }
        }

        // Validasi integritas graf sebelum update resmi
        validateDagAndTopoSort(projectTasks, projectDeps);

        const updatedTasks = [];
        let maxEffectiveShift = 0;

        for (const it of itemsRes.rows) {
          const fin = finalByTask.get(it.task_id);
          const prevEnd = computeInclusiveEndDate(
            it.previous_start_date,
            it.previous_duration_days
          );
          const finEnd = computeInclusiveEndDate(fin.final_start_date, fin.final_duration_days);
          const shiftDays = diffDaysUtc(prevEnd, finEnd);
          if (shiftDays > maxEffectiveShift) maxEffectiveShift = shiftDays;

          await client.query(
            `UPDATE approval_schedule_items
             SET final_start_date = $1, final_duration_days = $2
             WHERE approval_id = $3 AND task_id = $4`,
            [fin.final_start_date, fin.final_duration_days, approvalId, it.task_id]
          );

          const taskUpd = await client.query(
            `UPDATE tasks
             SET start_date = $1,
                 duration_days = $2,
                 version = version + 1
             WHERE id = $3 AND project_id = $4
             RETURNING id, title, start_date, duration_days, status, version`,
            [fin.final_start_date, fin.final_duration_days, it.task_id, projectId]
          );

          if (taskUpd.rowCount > 0) {
            updatedTasks.push({
              ...taskUpd.rows[0],
              end_date: finEnd,
              shift_days: shiftDays,
            });
          }
        }

        const doneApprovalRes = await client.query(
          `UPDATE pending_approvals
           SET status = $1,
               executed_at = NOW(),
               execution_error = NULL
           WHERE id = $2
           RETURNING *`,
          [targetFinalStatus, approvalId]
        );

        const estimatedCostImpact = Number(
          (Math.max(0, maxEffectiveShift) * dailyCost).toFixed(2)
        );

        // Catat audit log eksekusi HITL dalam transaksi yang sama
        const auditRunRes = await client.query(
          `INSERT INTO agent_runs (project_id, trigger_type, trigger_input, status, finished_at)
           VALUES ($1, 'APPROVAL_EXECUTION', $2, 'COMPLETED', NOW())
           RETURNING id`,
          [projectId, `Eksekusi ${targetFinalStatus} SCHEDULE_RESYNC (${approvalId})`]
        );

        await recordAgentLog(client, {
          runId: auditRunRes.rows[0].id,
          stepOrder: 1,
          toolName: 'propose_schedule_resync',
          executionMode: 'EXECUTED_HITL',
          summaryText: `Jadwal resmi diperbarui (${updatedTasks.length} fase, geser maks +${maxEffectiveShift} hari, estimasi biaya Rp ${Math.round(
            estimatedCostImpact
          ).toLocaleString('id-ID')}).`,
          payload: {
            approval_id: approvalId,
            decision,
            final_status: targetFinalStatus,
            edited_delay_days: payload.edited_delay_days ?? null,
            max_effective_shift_days: maxEffectiveShift,
            estimated_cost_impact: estimatedCostImpact,
            updated_tasks: updatedTasks.map((t) => ({
              task_id: t.id,
              title: t.title,
              start_date: t.start_date,
              duration_days: t.duration_days,
              end_date: t.end_date,
              version: t.version,
            })),
          },
          status: 'SUCCESS',
          latencyMs: Date.now() - start,
        });

        return {
          approval: doneApprovalRes.rows[0],
          updated_tasks: updatedTasks,
          max_effective_shift_days: maxEffectiveShift,
          estimated_cost_impact: estimatedCostImpact,
        };
      });

      return { ...txResult, executed: true };
    } catch (err) {
      const safeErr = redactString(err.message || 'Gagal memperbarui jadwal.');
      await query(
        `UPDATE pending_approvals SET status = 'FAILED', execution_error = $1 WHERE id = $2`,
        [safeErr, approvalId]
      ).catch(() => {});

      await createExecutionAuditLog({
        projectId,
        triggerInput: `Gagal eksekusi SCHEDULE_RESYNC (${approvalId})`,
        toolName: 'propose_schedule_resync',
        executionMode: 'SYSTEM_ERROR',
        summaryText: `Eksekusi revisi jadwal gagal: ${safeErr.slice(0, 180)}`,
        payload: { approval_id: approvalId, error: safeErr },
        status: 'FAILED',
        latencyMs: Date.now() - start,
      }).catch(() => {});

      throw err;
    }
  }

  // Cabang B: EXTERNAL_EMAIL (pengiriman eksternal di LUAR transaksi DB)
  const draftRes = await query(
    `SELECT
       aed.*,
       s.name AS stakeholder_name,
       s.email AS stakeholder_email
     FROM approval_email_drafts aed
     JOIN stakeholders s ON s.id = aed.stakeholder_id
     WHERE aed.approval_id = $1`,
    [approvalId]
  );

  if (draftRes.rowCount === 0) {
    await query(
      `UPDATE pending_approvals SET status = 'FAILED', execution_error = $1 WHERE id = $2`,
      ['Draf email tidak ditemukan.', approvalId]
    );
    throw new AppError(404, 'DRAFT_NOT_FOUND', 'Draf email eksternal tidak ditemukan.');
  }

  const draft = draftRes.rows[0];
  const finalSubject =
    decision === 'EDIT_APPROVE' && payload.edited_subject
      ? payload.edited_subject.trim().slice(0, 140)
      : draft.final_subject || draft.proposed_subject;
  const finalBody =
    decision === 'EDIT_APPROVE' && payload.edited_body
      ? payload.edited_body.trim()
      : draft.final_body || draft.proposed_body;

  // Simpan suntingan final PM terlebih dahulu sebelum HTTP eksternal agar tidak pernah hilang saat retry
  await query(
    `UPDATE approval_email_drafts
     SET final_subject = $1, final_body = $2
     WHERE approval_id = $3`,
    [finalSubject, finalBody, approvalId]
  );

  try {
    const sent = await sendExternalEmail({
      to: draft.stakeholder_email,
      subject: finalSubject,
      body: finalBody,
      idempotencyKey: claimed.idempotency_key,
    });

    await query(
      `UPDATE approval_email_drafts
       SET external_message_id = $1
       WHERE approval_id = $2`,
      [sent.messageId, approvalId]
    );

    const doneApprovalRes = await query(
      `UPDATE pending_approvals
       SET status = $1,
           executed_at = NOW(),
           execution_error = NULL
       WHERE id = $2
       RETURNING *`,
      [targetFinalStatus, approvalId]
    );

    await createExecutionAuditLog({
      projectId,
      triggerInput: `Pengiriman email eksternal (${approvalId}) ke ${draft.stakeholder_name}`,
      toolName: 'draft_external_notice',
      executionMode: 'EXECUTED_HITL',
      summaryText: `Email resmi terkirim ke ${draft.stakeholder_name} via ${sent.provider} (pasca-approval PM).`,
      payload: {
        approval_id: approvalId,
        decision,
        final_status: targetFinalStatus,
        provider: sent.provider,
        external_message_id: sent.messageId,
        stakeholder_id: draft.stakeholder_id,
        stakeholder_name: draft.stakeholder_name,
        recipient_email: draft.stakeholder_email,
        subject: finalSubject,
      },
      status: 'SUCCESS',
      latencyMs: Date.now() - start,
    });

    return {
      approval: doneApprovalRes.rows[0],
      email: {
        provider: sent.provider,
        external_message_id: sent.messageId,
        stakeholder_name: draft.stakeholder_name,
        final_subject: finalSubject,
      },
      executed: true,
    };
  } catch (err) {
    const safeErr = redactString(err.message || 'Gagal mengirim email eksternal.');

    await query(
      `UPDATE pending_approvals
       SET status = 'FAILED', execution_error = $1
       WHERE id = $2`,
      [safeErr, approvalId]
    ).catch(() => {});

    await createExecutionAuditLog({
      projectId,
      triggerInput: `Gagal kirim email eksternal (${approvalId})`,
      toolName: 'draft_external_notice',
      executionMode: 'SYSTEM_ERROR',
      summaryText: `Pengiriman email ke ${draft.stakeholder_name} gagal (dapat di-Retry): ${safeErr.slice(
        0,
        150
      )}`,
      payload: {
        approval_id: approvalId,
        stakeholder_name: draft.stakeholder_name,
        recipient_email: draft.stakeholder_email,
        error: safeErr,
      },
      status: 'FAILED',
      latencyMs: Date.now() - start,
    }).catch(() => {});

    throw new AppError(
      err instanceof AppError ? err.statusCode : 502,
      err instanceof AppError ? err.code : 'EMAIL_DELIVERY_FAILED',
      `Pengiriman email eksternal gagal (${safeErr}). Draf tetap tersimpan dan bisa dicoba ulang (Retry).`
    );
  }
}
