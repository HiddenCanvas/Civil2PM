import { query } from '../config/db.js';
import { AppError } from '../utils/apiResponse.js';
import {
  addDaysUtc,
  computeInclusiveEndDate,
  maxIsoDate,
  toIsoDateString,
} from '../utils/dateUtc.js';
import { redactPayload } from '../utils/redact.js';
import { validateDagAndTopoSort } from '../services/cascadeEngine.service.js';
import { generateShareToken } from '../services/project.service.js';

export async function recordAgentLog(
  executor,
  {
    runId,
    stepOrder,
    toolName,
    executionMode,
    summaryText,
    payload = null,
    status = 'SUCCESS',
    latencyMs = null,
  }
) {
  const exec = executor?.query ? executor : { query };
  const safePayload = payload !== null && payload !== undefined ? redactPayload(payload) : null;
  const safeSummary = String(summaryText || toolName).slice(0, 255);
  const safeTool = String(toolName).slice(0, 60);
  const safeLatency =
    latencyMs !== null && latencyMs !== undefined ? Math.max(0, Math.round(Number(latencyMs))) : null;

  const { rows } = await exec.query(
    `INSERT INTO agent_logs (
       run_id, step_order, tool_name, execution_mode, summary_text, payload_json, status, latency_ms
     )
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8)
     RETURNING id, run_id, step_order, tool_name, execution_mode, summary_text, payload_json, status, latency_ms, created_at`,
    [
      runId,
      stepOrder,
      safeTool,
      executionMode,
      safeSummary,
      safePayload !== null ? JSON.stringify(safePayload) : null,
      status,
      safeLatency,
    ]
  );

  return rows[0];
}

function matchStakeholderByRole(stakeholders, recommendedRole) {
  if (!Array.isArray(stakeholders) || stakeholders.length === 0) return null;
  if (!recommendedRole) {
    const internal = stakeholders.find((s) => s.category === 'INTERNAL');
    return internal?.id ?? stakeholders[0].id;
  }

  const needle = recommendedRole.toLowerCase();
  const exactish = stakeholders.find(
    (s) =>
      s.role_title.toLowerCase().includes(needle) ||
      needle.includes(s.role_title.toLowerCase()) ||
      s.name.toLowerCase().includes(needle)
  );
  if (exactish) return exactish.id;

  // Heuristik kata kunci peran konstruksi
  const keywords = needle.split(/[\s,/()-]+/).filter((w) => w.length >= 4);
  for (const kw of keywords) {
    const found = stakeholders.find(
      (s) => s.role_title.toLowerCase().includes(kw) || s.name.toLowerCase().includes(kw)
    );
    if (found) return found.id;
  }

  const internal = stakeholders.find((s) => s.category === 'INTERNAL');
  return internal?.id ?? null;
}

/**
 * Menulis proyek baru + stakeholder awal + WBS berantai (mapping temp_key -> UUID asli DB)
 * dalam 1 transaksi PostgreSQL setelah validasi Kahn's DAG & kalkulasi tanggal UTC deterministik.
 */
export async function handleCreateProjectWbs(client, { userId, projectPayload, wbsArgs }) {
  const typeRes = await client.query('SELECT code FROM project_types WHERE code = $1', [
    projectPayload.project_type_code,
  ]);
  if (typeRes.rowCount === 0) {
    throw new AppError(
      400,
      'INVALID_PROJECT_TYPE',
      `Tipe proyek tidak valid: ${projectPayload.project_type_code}`
    );
  }

  // 1. Validasi DAG berdasarkan temp_key
  const virtualTasks = wbsArgs.tasks.map((t, idx) => ({
    id: t.temp_key,
    phase_order: idx + 1,
    title: t.title,
    duration_days: t.duration_days,
    recommended_role: t.recommended_role,
  }));

  const virtualDeps = [];
  for (const t of wbsArgs.tasks) {
    for (const depKey of new Set(t.depends_on_keys || [])) {
      virtualDeps.push({ task_id: t.temp_key, depends_on_task_id: depKey });
    }
  }

  const { orderedIds, taskMap, predecessorsMap } = validateDagAndTopoSort(
    virtualTasks,
    virtualDeps
  );

  // 2. Hitung tanggal mulai & selesai secara deterministik (UTC murni inklusif)
  const baseStartDate = toIsoDateString(projectPayload.start_date);
  const scheduledByKey = new Map();

  for (const key of orderedIds) {
    const t = taskMap.get(key);
    const preds = predecessorsMap.get(key);
    let startDate = baseStartDate;

    if (preds && preds.size > 0) {
      let latestNextStart = null;
      for (const predKey of preds) {
        const predSched = scheduledByKey.get(predKey);
        const candidate = addDaysUtc(predSched.end_date, 1);
        latestNextStart = latestNextStart ? maxIsoDate(latestNextStart, candidate) : candidate;
      }
      if (latestNextStart) startDate = latestNextStart;
    }

    const endDate = computeInclusiveEndDate(startDate, t.duration_days);
    scheduledByKey.set(key, { start_date: startDate, end_date: endDate });
  }

  // 3. Insert projects
  const shareToken = generateShareToken();
  const projectRes = await client.query(
    `INSERT INTO projects (
       owner_user_id, project_type_code, name, unit_spec, start_date, target_end_date,
       daily_operational_cost, special_constraints, auto_internal_alert, public_share_token
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     RETURNING *`,
    [
      userId,
      projectPayload.project_type_code,
      projectPayload.name,
      projectPayload.unit_spec,
      baseStartDate,
      projectPayload.target_end_date ?? null,
      projectPayload.daily_operational_cost ?? 0,
      projectPayload.special_constraints ?? null,
      projectPayload.auto_internal_alert ?? true,
      shareToken,
    ]
  );
  const project = projectRes.rows[0];

  await client.query(
    `INSERT INTO project_members (project_id, user_id, member_role, stakeholder_id)
     VALUES ($1, $2, 'PM', NULL)
     ON CONFLICT (project_id, user_id) DO NOTHING`,
    [project.id, userId]
  );

  // 4. Insert stakeholders awal jika dikirim
  const createdStakeholders = [];
  if (Array.isArray(projectPayload.stakeholders)) {
    for (const st of projectPayload.stakeholders) {
      const stRes = await client.query(
        `INSERT INTO stakeholders (name, category, email, telegram_chat_id)
         VALUES ($1, $2, $3, $4)
         RETURNING id, name, category, email, telegram_chat_id`,
        [st.name, st.category, st.email ?? null, st.telegram_chat_id ?? null]
      );
      await client.query(
        `INSERT INTO project_stakeholders (project_id, stakeholder_id, role_title, is_active)
         VALUES ($1, $2, $3, TRUE)`,
        [project.id, stRes.rows[0].id, st.role_title]
      );
      createdStakeholders.push({ ...stRes.rows[0], role_title: st.role_title, is_active: true });
    }
  }

  // 5. Insert tasks sesuai urutan topologi -> petakan temp_key ke UUID asli PostgreSQL
  const keyToUuid = new Map();
  const createdTasks = [];
  let phaseOrder = 1;

  for (const key of orderedIds) {
    const t = taskMap.get(key);
    const sched = scheduledByKey.get(key);
    const assignedStakeholderId = matchStakeholderByRole(createdStakeholders, t.recommended_role);

    const taskRes = await client.query(
      `INSERT INTO tasks (
         project_id, stakeholder_id, phase_order, title, start_date, duration_days, progress_pct, status
       )
       VALUES ($1, $2, $3, $4, $5, $6, 0, 'NOT_STARTED')
       RETURNING id, project_id, stakeholder_id, phase_order, title, start_date, duration_days, progress_pct, status, version`,
      [project.id, assignedStakeholderId, phaseOrder, t.title, sched.start_date, t.duration_days]
    );

    const row = taskRes.rows[0];
    keyToUuid.set(key, row.id);
    createdTasks.push({
      ...row,
      temp_key: key,
      end_date: sched.end_date,
      depends_on_ids: [],
    });
    phaseOrder += 1;
  }

  // 6. Insert task_dependencies dengan UUID asli
  let depsCreated = 0;
  for (const edge of virtualDeps) {
    const taskId = keyToUuid.get(edge.task_id);
    const dependsOnId = keyToUuid.get(edge.depends_on_task_id);
    await client.query(
      `INSERT INTO task_dependencies (task_id, depends_on_task_id)
       VALUES ($1, $2)
       ON CONFLICT DO NOTHING`,
      [taskId, dependsOnId]
    );
    const targetTask = createdTasks.find((t) => t.id === taskId);
    if (targetTask) targetTask.depends_on_ids.push(dependsOnId);
    depsCreated += 1;
  }

  const plannedEndDate = createdTasks.reduce(
    (max, t) => (max && max > t.end_date ? max : t.end_date),
    null
  );

  return {
    project: {
      ...project,
      daily_operational_cost: Number(project.daily_operational_cost),
      planned_end_date: plannedEndDate,
    },
    stakeholders: createdStakeholders,
    tasks: createdTasks,
    dependencies_created: depsCreated,
  };
}

/**
 * Menangani mutasi AI Re-Adjust (add_tasks, update_tasks, remove_task_ids)
 * dalam 1 transaksi dengan validasi DAG penuh sebelum menulis ke DB.
 */
export async function handleUpdateProjectWbs(
  client,
  { projectId, projectStartDate, existingTasks, existingDeps, wbsUpdateArgs }
) {
  const existingById = new Map(existingTasks.map((t) => [t.id, { ...t }]));
  const removeSet = new Set(wbsUpdateArgs.remove_task_ids || []);

  for (const remId of removeSet) {
    if (!existingById.has(remId)) {
      throw new AppError(
        400,
        'INVALID_REMOVE_TASK',
        `Task yang akan dihapus (${remId}) tidak ditemukan di proyek ini.`
      );
    }
  }

  // Cek update_tasks terhadap task eksisting yang tidak dihapus
  const updatedExistingMap = new Map();
  for (const t of existingTasks) {
    if (!removeSet.has(t.id)) {
      updatedExistingMap.set(t.id, { ...t });
    }
  }

  // Validasi stakeholder_id yang direferensikan agar selalu anggota proyek ini
  const validStRes = await client.query(
    'SELECT stakeholder_id FROM project_stakeholders WHERE project_id = $1',
    [projectId]
  );
  const validStakeholderIds = new Set(validStRes.rows.map((r) => r.stakeholder_id));

  const directlyUpdatedIds = new Set();
  for (const upd of wbsUpdateArgs.update_tasks || []) {
    const target = updatedExistingMap.get(upd.task_id);
    if (!target) {
      throw new AppError(
        400,
        'INVALID_UPDATE_TASK',
        `Task yang akan diubah (${upd.task_id}) tidak ditemukan atau sudah dihapus.`
      );
    }
    if (upd.title !== undefined) target.title = upd.title;
    if (upd.duration_days !== undefined) target.duration_days = upd.duration_days;
    if (upd.start_date !== undefined) target.start_date = upd.start_date;
    if (upd.status !== undefined) target.status = upd.status;
    if (upd.progress_pct !== undefined) {
      target.progress_pct = upd.progress_pct;
      if (upd.status === undefined) {
        if (upd.progress_pct === 100) target.status = 'COMPLETED';
        else if (upd.progress_pct > 0 && target.status === 'NOT_STARTED') target.status = 'IN_PROGRESS';
      }
    }
    if (upd.stakeholder_id !== undefined) {
      if (upd.stakeholder_id && !validStakeholderIds.has(upd.stakeholder_id)) {
        throw new AppError(
          400,
          'INVALID_STAKEHOLDER',
          'Stakeholder yang ditugaskan tidak terdaftar pada proyek ini.'
        );
      }
      target.stakeholder_id = upd.stakeholder_id;
    }
    directlyUpdatedIds.add(target.id);
  }

  // Bangun graf gabungan untuk validasi Kahn's DAG (eksisting tersisa + add_tasks berbasis temp_key)
  const addKeySet = new Set();
  const maxPhase = Array.from(updatedExistingMap.values()).reduce(
    (m, t) => Math.max(m, Number(t.phase_order || 0)),
    0
  );

  const combinedTasks = Array.from(updatedExistingMap.values()).map((t) => ({
    id: t.id,
    phase_order: t.phase_order,
    title: t.title,
    start_date: t.start_date,
    duration_days: t.duration_days,
    is_new: false,
  }));

  const newTaskDefs = (wbsUpdateArgs.add_tasks || []).map((nt, idx) => {
    const vId = `new:${nt.temp_key}`;
    if (addKeySet.has(nt.temp_key)) {
      throw new AppError(400, 'DUPLICATE_TEMP_KEY', `temp_key duplikat: ${nt.temp_key}`);
    }
    addKeySet.add(nt.temp_key);
    return {
      ...nt,
      virtual_id: vId,
      phase_order: maxPhase + idx + 1,
    };
  });

  for (const nt of newTaskDefs) {
    combinedTasks.push({
      id: nt.virtual_id,
      phase_order: nt.phase_order,
      title: nt.title,
      start_date: nt.start_date,
      duration_days: nt.duration_days,
      is_new: true,
    });
  }

  const combinedDeps = existingDeps
    .filter((d) => !removeSet.has(d.task_id) && !removeSet.has(d.depends_on_task_id))
    .map((d) => ({ task_id: d.task_id, depends_on_task_id: d.depends_on_task_id }));

  for (const nt of newTaskDefs) {
    for (const depUuid of new Set(nt.depends_on_task_ids || [])) {
      combinedDeps.push({ task_id: nt.virtual_id, depends_on_task_id: depUuid });
    }
    for (const depKey of new Set(nt.depends_on_keys || [])) {
      combinedDeps.push({ task_id: nt.virtual_id, depends_on_task_id: `new:${depKey}` });
    }
  }

  const { orderedIds, predecessorsMap } = validateDagAndTopoSort(combinedTasks, combinedDeps);

  // Hitung tanggal mulai deterministik + forward cascade otomatis untuk fase turunan
  const dateMap = new Map();
  const cascadedExistingIds = new Set();

  for (const nodeId of orderedIds) {
    const def = newTaskDefs.find((n) => n.virtual_id === nodeId);
    const preds = predecessorsMap.get(nodeId);

    if (def) {
      let startDate = def.start_date ? toIsoDateString(def.start_date) : null;
      if (!startDate && preds && preds.size > 0) {
        let latestNext = null;
        for (const predId of preds) {
          const predRange = dateMap.get(predId);
          if (predRange) {
            const cand = addDaysUtc(predRange.end_date, 1);
            latestNext = latestNext ? maxIsoDate(latestNext, cand) : cand;
          }
        }
        startDate = latestNext;
      }
      if (!startDate) {
        startDate = toIsoDateString(projectStartDate);
      }

      dateMap.set(nodeId, {
        start_date: startDate,
        end_date: computeInclusiveEndDate(startDate, Number(def.duration_days)),
      });
    } else {
      const target = updatedExistingMap.get(nodeId);
      let startDate = toIsoDateString(target.start_date);

      if (preds && preds.size > 0) {
        for (const predId of preds) {
          const predRange = dateMap.get(predId);
          if (predRange) {
            const requiredStart = addDaysUtc(predRange.end_date, 1);
            if (requiredStart > startDate) {
              startDate = requiredStart;
              target.start_date = requiredStart;
              if (!directlyUpdatedIds.has(nodeId)) {
                cascadedExistingIds.add(nodeId);
              }
            }
          }
        }
      }

      dateMap.set(nodeId, {
        start_date: startDate,
        end_date: computeInclusiveEndDate(startDate, Number(target.duration_days)),
      });
    }
  }

  // Eksekusi mutasi ke PostgreSQL
  for (const remId of removeSet) {
    await client.query('DELETE FROM tasks WHERE id = $1 AND project_id = $2', [remId, projectId]);
  }

  const idsToPersist = new Set([...directlyUpdatedIds, ...cascadedExistingIds]);
  for (const taskId of idsToPersist) {
    const target = updatedExistingMap.get(taskId);
    await client.query(
      `UPDATE tasks
       SET title = $1,
           duration_days = $2,
           start_date = $3,
           status = $4,
           progress_pct = $5,
           stakeholder_id = $6,
           version = version + 1
       WHERE id = $7 AND project_id = $8`,
      [
        target.title,
        target.duration_days,
        target.start_date,
        target.status,
        target.progress_pct,
        target.stakeholder_id ?? null,
        target.id,
        projectId,
      ]
    );
  }

  const virtualToUuid = new Map();
  const addedTasks = [];

  for (const def of newTaskDefs) {
    const range = dateMap.get(def.virtual_id);
    const assignedStakeholderId =
      def.stakeholder_id && validStakeholderIds.has(def.stakeholder_id)
        ? def.stakeholder_id
        : null;
    const insRes = await client.query(
      `INSERT INTO tasks (
         project_id, stakeholder_id, phase_order, title, start_date, duration_days, progress_pct, status
       )
       VALUES ($1, $2, $3, $4, $5, $6, 0, 'NOT_STARTED')
       RETURNING id, phase_order, title, start_date, duration_days, progress_pct, status, version`,
      [
        projectId,
        assignedStakeholderId,
        def.phase_order,
        def.title,
        range.start_date,
        def.duration_days,
      ]
    );
    const created = insRes.rows[0];
    virtualToUuid.set(def.virtual_id, created.id);
    addedTasks.push({ ...created, end_date: range.end_date });
  }

  for (const def of newTaskDefs) {
    const realTaskId = virtualToUuid.get(def.virtual_id);
    const depRealIds = new Set();
    for (const depUuid of def.depends_on_task_ids || []) {
      depRealIds.add(depUuid);
    }
    for (const depKey of def.depends_on_keys || []) {
      const mapped = virtualToUuid.get(`new:${depKey}`);
      if (mapped) depRealIds.add(mapped);
    }

    for (const depId of depRealIds) {
      await client.query(
        `INSERT INTO task_dependencies (task_id, depends_on_task_id)
         VALUES ($1, $2)
         ON CONFLICT DO NOTHING`,
        [realTaskId, depId]
      );
    }
  }

  return {
    added_count: addedTasks.length,
    updated_count: directlyUpdatedIds.size,
    cascaded_count: cascadedExistingIds.size,
    removed_count: removeSet.size,
    added_tasks: addedTasks,
    cascaded_task_ids: Array.from(cascadedExistingIds),
  };
}

/**
 * Menyimpan antrean Approval Gate untuk revisi jadwal (SCHEDULE_RESYNC)
 * menggunakan hasil tanggal pasti dari cascadeEngine.
 */
export async function handleProposeScheduleResync(client, { runId, cascadeResult, idempotencyKey }) {
  const approvalRes = await client.query(
    `INSERT INTO pending_approvals (run_id, action_type, status, idempotency_key)
     VALUES ($1, 'SCHEDULE_RESYNC', 'PENDING', $2)
     RETURNING id, run_id, action_type, status, idempotency_key, created_at`,
    [runId, idempotencyKey]
  );

  const approval = approvalRes.rows[0];

  for (const item of cascadeResult.affected_tasks) {
    await client.query(
      `INSERT INTO approval_schedule_items (
         approval_id, task_id,
         previous_start_date, previous_duration_days,
         proposed_start_date, proposed_duration_days
       )
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        approval.id,
        item.task_id,
        item.previous_start_date,
        item.previous_duration_days,
        item.proposed_start_date,
        item.proposed_duration_days,
      ]
    );
  }

  return {
    ...approval,
    affected_task_count: cascadeResult.affected_tasks.length,
    max_shift_days: cascadeResult.summary.max_shift_days,
    estimated_cost_impact: cascadeResult.summary.estimated_cost_impact,
  };
}

/**
 * Menyimpan draf email eksternal ke Approval Gate (EXTERNAL_EMAIL + approval_email_drafts).
 * Memverifikasi setiap stakeholder_id adalah anggota EXTERNAL aktif dengan email valid.
 */
export async function handleDraftExternalNotice(
  client,
  { runId, externalStakeholders, validTaskIds, drafts, idempotencyPrefix }
) {
  const allowedStakeholderMap = new Map(
    externalStakeholders
      .filter((s) => s.category === 'EXTERNAL' && s.is_active && s.email)
      .map((s) => [s.id, s])
  );

  const seenStakeholders = new Set();
  const createdApprovals = [];

  for (const draft of drafts) {
    const stakeholder = allowedStakeholderMap.get(draft.stakeholder_id);
    if (!stakeholder || seenStakeholders.has(stakeholder.id)) {
      continue;
    }
    seenStakeholders.add(stakeholder.id);

    const relatedTaskId =
      draft.related_task_id && validTaskIds.has(draft.related_task_id)
        ? draft.related_task_id
        : null;

    const idempotencyKey = `${idempotencyPrefix}-${stakeholder.id.slice(0, 8)}`;

    const approvalRes = await client.query(
      `INSERT INTO pending_approvals (run_id, action_type, status, idempotency_key)
       VALUES ($1, 'EXTERNAL_EMAIL', 'PENDING', $2)
       RETURNING id, run_id, action_type, status, idempotency_key, created_at`,
      [runId, idempotencyKey]
    );

    const approval = approvalRes.rows[0];
    await client.query(
      `INSERT INTO approval_email_drafts (
         approval_id, stakeholder_id, related_task_id, proposed_subject, proposed_body
       )
       VALUES ($1, $2, $3, $4, $5)`,
      [
        approval.id,
        stakeholder.id,
        relatedTaskId,
        draft.subject.slice(0, 140),
        draft.body,
      ]
    );

    createdApprovals.push({
      ...approval,
      stakeholder_id: stakeholder.id,
      stakeholder_name: stakeholder.name,
      stakeholder_role: stakeholder.role_title,
      related_task_id: relatedTaskId,
      proposed_subject: draft.subject.slice(0, 140),
    });
  }

  return createdApprovals;
}
