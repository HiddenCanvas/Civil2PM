import { withTransaction } from '../config/db.js';
import { AppError } from '../utils/apiResponse.js';
import {
  computeCascadeFromEditedTask,
  validateDagAndTopoSort,
} from './cascadeEngine.service.js';

async function loadProjectTaskGraph(client, projectId) {
  const tasksRes = await client.query(
    `SELECT id, project_id, stakeholder_id, phase_order, title, start_date, duration_days, progress_pct, status, version
     FROM tasks
     WHERE project_id = $1
     ORDER BY phase_order ASC, id ASC
     FOR UPDATE`,
    [projectId]
  );

  const taskIds = tasksRes.rows.map((t) => t.id);
  let deps = [];
  if (taskIds.length > 0) {
    const depsRes = await client.query(
      `SELECT task_id, depends_on_task_id
       FROM task_dependencies
       WHERE task_id = ANY($1::uuid[])`,
      [taskIds]
    );
    deps = depsRes.rows;
  }

  return { tasks: tasksRes.rows, dependencies: deps };
}

async function assertStakeholderMember(client, projectId, stakeholderId) {
  if (!stakeholderId) return;
  const memberRes = await client.query(
    `SELECT 1
     FROM project_stakeholders
     WHERE project_id = $1 AND stakeholder_id = $2`,
    [projectId, stakeholderId]
  );
  if (memberRes.rowCount === 0) {
    throw new AppError(
      400,
      'INVALID_STAKEHOLDER',
      'Stakeholder tidak terdaftar pada proyek ini.'
    );
  }
}

async function fetchTaskWithSchedule(client, taskId) {
  const [taskRes, depsRes] = await Promise.all([
    client.query(
      `SELECT
         v.*,
         s.name AS stakeholder_name,
         s.category AS stakeholder_category,
         ps.role_title AS stakeholder_role
       FROM v_tasks_schedule v
       LEFT JOIN stakeholders s ON s.id = v.stakeholder_id
       LEFT JOIN project_stakeholders ps
         ON ps.project_id = v.project_id AND ps.stakeholder_id = v.stakeholder_id
       WHERE v.id = $1`,
      [taskId]
    ),
    client.query(
      'SELECT depends_on_task_id FROM task_dependencies WHERE task_id = $1',
      [taskId]
    ),
  ]);

  if (taskRes.rowCount === 0) return null;
  return {
    ...taskRes.rows[0],
    depends_on_ids: depsRes.rows.map((r) => r.depends_on_task_id),
  };
}

export async function createTask(projectId, userId, payload) {
  return withTransaction(async (client) => {
    const projRes = await client.query(
      'SELECT id FROM projects WHERE id = $1 AND owner_user_id = $2',
      [projectId, userId]
    );
    if (projRes.rowCount === 0) {
      throw new AppError(404, 'PROJECT_NOT_FOUND', 'Proyek tidak ditemukan.');
    }

    await assertStakeholderMember(client, projectId, payload.stakeholder_id);

    const { tasks: existingTasks, dependencies: existingDeps } = await loadProjectTaskGraph(
      client,
      projectId
    );

    const maxPhase = existingTasks.reduce(
      (max, t) => Math.max(max, Number(t.phase_order || 0)),
      0
    );
    const phaseOrder = payload.phase_order ?? maxPhase + 1;
    const status = payload.status ?? 'NOT_STARTED';
    const progressPct =
      payload.progress_pct !== undefined
        ? payload.progress_pct
        : status === 'COMPLETED'
          ? 100
          : 0;

    const insertRes = await client.query(
      `INSERT INTO tasks (
         project_id, stakeholder_id, phase_order, title, start_date, duration_days, progress_pct, status
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id, project_id, stakeholder_id, phase_order, title, start_date, duration_days, progress_pct, status, version`,
      [
        projectId,
        payload.stakeholder_id ?? null,
        phaseOrder,
        payload.title,
        payload.start_date,
        payload.duration_days,
        progressPct,
        status,
      ]
    );

    const created = insertRes.rows[0];
    const depIds = [...new Set(payload.depends_on_ids || [])];

    if (depIds.length > 0) {
      const candidateTasks = [...existingTasks, created];
      const candidateDeps = [
        ...existingDeps,
        ...depIds.map((depId) => ({ task_id: created.id, depends_on_task_id: depId })),
      ];

      // Validasi DAG + kepemilikan proyek (menolak siklus 409 CYCLE_DETECTED)
      validateDagAndTopoSort(candidateTasks, candidateDeps);

      for (const depId of depIds) {
        await client.query(
          `INSERT INTO task_dependencies (task_id, depends_on_task_id)
           VALUES ($1, $2)
           ON CONFLICT DO NOTHING`,
          [created.id, depId]
        );
      }
    }

    return fetchTaskWithSchedule(client, created.id);
  });
}

export async function updateTask(projectId, userId, taskId, payload) {
  return withTransaction(async (client) => {
    const projRes = await client.query(
      'SELECT id, daily_operational_cost FROM projects WHERE id = $1 AND owner_user_id = $2',
      [projectId, userId]
    );
    if (projRes.rowCount === 0) {
      throw new AppError(404, 'PROJECT_NOT_FOUND', 'Proyek tidak ditemukan.');
    }

    const { tasks, dependencies } = await loadProjectTaskGraph(client, projectId);
    const current = tasks.find((t) => t.id === taskId);
    if (!current) {
      throw new AppError(404, 'TASK_NOT_FOUND', 'Fase pekerjaan tidak ditemukan di proyek ini.');
    }

    // Optimistic locking wajib
    if (Number(current.version) !== Number(payload.version)) {
      throw new AppError(
        409,
        'VERSION_CONFLICT',
        `Versi task usang (dikirim v${payload.version}, terbaru v${current.version}). Muat ulang jadwal terlebih dahulu.`
      );
    }

    if (payload.stakeholder_id !== undefined && payload.stakeholder_id !== null) {
      await assertStakeholderMember(client, projectId, payload.stakeholder_id);
    }

    const nextStartDate = payload.start_date ?? current.start_date;
    const nextDurationDays = payload.duration_days ?? current.duration_days;
    const nextStatus = payload.status ?? current.status;
    let nextProgressPct = payload.progress_pct ?? current.progress_pct;
    if (payload.progress_pct === undefined && payload.status === 'COMPLETED') {
      nextProgressPct = 100;
    }

    // Jika depends_on_ids dikirim sekaligus, validasi DAG terlebih dahulu
    let effectiveDeps = dependencies;
    if (payload.depends_on_ids !== undefined) {
      const nextDepIds = [...new Set(payload.depends_on_ids)];
      effectiveDeps = [
        ...dependencies.filter((d) => d.task_id !== taskId),
        ...nextDepIds.map((depId) => ({ task_id: taskId, depends_on_task_id: depId })),
      ];
      validateDagAndTopoSort(tasks, effectiveDeps);
    }

    // Hitung efek domino bila auto_cascade aktif dan jadwal berubah
    let cascadedUpdates = [];
    let cascadeSummary = null;
    const scheduleChanged =
      nextStartDate !== current.start_date || Number(nextDurationDays) !== Number(current.duration_days);

    if (payload.auto_cascade && scheduleChanged) {
      const cascade = computeCascadeFromEditedTask({
        tasks,
        dependencies: effectiveDeps,
        editedTaskId: taskId,
        newStartDate: nextStartDate,
        newDurationDays: Number(nextDurationDays),
        dailyOperationalCost: Number(projRes.rows[0].daily_operational_cost || 0),
      });
      cascadedUpdates = cascade.affected_tasks.filter((item) => item.task_id !== taskId);
      cascadeSummary = cascade.summary;
    }

    await client.query(
      `UPDATE tasks
       SET
         title = $1,
         phase_order = $2,
         stakeholder_id = $3,
         start_date = $4,
         duration_days = $5,
         progress_pct = $6,
         status = $7,
         version = version + 1
       WHERE id = $8 AND project_id = $9`,
      [
        payload.title ?? current.title,
        payload.phase_order ?? current.phase_order,
        payload.stakeholder_id !== undefined ? payload.stakeholder_id : current.stakeholder_id,
        nextStartDate,
        nextDurationDays,
        nextProgressPct,
        nextStatus,
        taskId,
        projectId,
      ]
    );

    if (payload.depends_on_ids !== undefined) {
      await client.query('DELETE FROM task_dependencies WHERE task_id = $1', [taskId]);
      for (const depId of [...new Set(payload.depends_on_ids)]) {
        await client.query(
          `INSERT INTO task_dependencies (task_id, depends_on_task_id)
           VALUES ($1, $2)
           ON CONFLICT DO NOTHING`,
          [taskId, depId]
        );
      }
    }

    const cascadedTasksResult = [];
    for (const item of cascadedUpdates) {
      await client.query(
        `UPDATE tasks
         SET start_date = $1, duration_days = $2, version = version + 1
         WHERE id = $3 AND project_id = $4`,
        [item.proposed_start_date, item.proposed_duration_days, item.task_id, projectId]
      );
      const refreshed = await fetchTaskWithSchedule(client, item.task_id);
      if (refreshed) cascadedTasksResult.push(refreshed);
    }

    const updatedTask = await fetchTaskWithSchedule(client, taskId);
    return {
      task: updatedTask,
      cascaded_tasks: cascadedTasksResult,
      cascade_summary: cascadeSummary,
    };
  });
}

export async function deleteTask(projectId, userId, taskId) {
  return withTransaction(async (client) => {
    const projRes = await client.query(
      'SELECT id FROM projects WHERE id = $1 AND owner_user_id = $2',
      [projectId, userId]
    );
    if (projRes.rowCount === 0) {
      throw new AppError(404, 'PROJECT_NOT_FOUND', 'Proyek tidak ditemukan.');
    }

    const { rows, rowCount } = await client.query(
      `DELETE FROM tasks
       WHERE id = $1 AND project_id = $2
       RETURNING id, title`,
      [taskId, projectId]
    );

    if (rowCount === 0) {
      throw new AppError(404, 'TASK_NOT_FOUND', 'Fase pekerjaan tidak ditemukan di proyek ini.');
    }

    return rows[0];
  });
}

export async function replaceTaskDependencies(projectId, userId, taskId, dependsOnIds) {
  return withTransaction(async (client) => {
    const projRes = await client.query(
      'SELECT id FROM projects WHERE id = $1 AND owner_user_id = $2',
      [projectId, userId]
    );
    if (projRes.rowCount === 0) {
      throw new AppError(404, 'PROJECT_NOT_FOUND', 'Proyek tidak ditemukan.');
    }

    const { tasks, dependencies } = await loadProjectTaskGraph(client, projectId);
    const current = tasks.find((t) => t.id === taskId);
    if (!current) {
      throw new AppError(404, 'TASK_NOT_FOUND', 'Fase pekerjaan tidak ditemukan di proyek ini.');
    }

    const uniqueDeps = [...new Set(dependsOnIds)];
    const candidateDeps = [
      ...dependencies.filter((d) => d.task_id !== taskId),
      ...uniqueDeps.map((depId) => ({ task_id: taskId, depends_on_task_id: depId })),
    ];

    validateDagAndTopoSort(tasks, candidateDeps);

    await client.query('DELETE FROM task_dependencies WHERE task_id = $1', [taskId]);
    for (const depId of uniqueDeps) {
      await client.query(
        `INSERT INTO task_dependencies (task_id, depends_on_task_id)
         VALUES ($1, $2)
         ON CONFLICT DO NOTHING`,
        [taskId, depId]
      );
    }

    return {
      task_id: taskId,
      depends_on_ids: uniqueDeps,
    };
  });
}

/**
 * Update progres lapangan oleh Pengawas Lapangan (SUPERVISOR) atau PM.
 * Sengaja membatasi perubahan HANYA pada progress_pct & status (tidak mengubah jadwal/biaya/WBS).
 */
export async function updateTaskProgress(
  projectId,
  userId,
  taskId,
  { version, progress_pct, status }
) {
  return withTransaction(async (client) => {
    const accessRes = await client.query(
      `SELECT p.id
       FROM projects p
       LEFT JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = $2
       WHERE p.id = $1
         AND (p.owner_user_id = $2 OR pm.member_role IN ('PM', 'SUPERVISOR'))`,
      [projectId, userId]
    );
    if (accessRes.rowCount === 0) {
      throw new AppError(404, 'PROJECT_NOT_FOUND', 'Proyek tidak ditemukan atau akses ditolak.');
    }

    const curRes = await client.query(
      'SELECT id, progress_pct, status, version FROM tasks WHERE id = $1 AND project_id = $2 FOR UPDATE',
      [taskId, projectId]
    );
    if (curRes.rowCount === 0) {
      throw new AppError(404, 'TASK_NOT_FOUND', 'Fase pekerjaan tidak ditemukan di proyek ini.');
    }

    const current = curRes.rows[0];
    if (Number(current.version) !== Number(version)) {
      throw new AppError(
        409,
        'VERSION_CONFLICT',
        `Versi fase sudah berubah (saat ini v${current.version}). Muat ulang sebelum menyimpan.`
      );
    }

    const nextProgress = progress_pct !== undefined ? progress_pct : current.progress_pct;
    const nextStatus =
      status !== undefined
        ? status
        : nextProgress === 100
          ? 'COMPLETED'
          : nextProgress > 0 && current.status === 'NOT_STARTED'
            ? 'IN_PROGRESS'
            : current.status;

    await client.query(
      `UPDATE tasks
       SET progress_pct = $1,
           status = $2,
           version = version + 1
       WHERE id = $3 AND project_id = $4`,
      [nextProgress, nextStatus, taskId, projectId]
    );

    return fetchTaskWithSchedule(client, taskId);
  });
}
