import { AppError } from '../utils/apiResponse.js';
import {
  addDaysUtc,
  computeInclusiveEndDate,
  diffDaysUtc,
  maxIsoDate,
  minIsoDate,
  toIsoDateString,
} from '../utils/dateUtc.js';

/**
 * Validasi DAG & pengurutan topologi memakai Kahn's Algorithm.
 * Menolak ketergantungan diri sendiri, referensi task tak dikenal,
 * serta siklus melingkar (error 409 CYCLE_DETECTED).
 */
export function validateDagAndTopoSort(tasks, dependencies = []) {
  const taskMap = new Map();
  const inDegree = new Map();
  const dependentsMap = new Map(); // predId -> Set<succId>
  const predecessorsMap = new Map(); // taskId -> Set<predId>

  for (const task of tasks) {
    const id = String(task.id);
    if (taskMap.has(id)) {
      throw new AppError(400, 'DUPLICATE_TASK_ID', `Duplikasi ID task terdeteksi: ${id}`);
    }
    taskMap.set(id, task);
    inDegree.set(id, 0);
    dependentsMap.set(id, new Set());
    predecessorsMap.set(id, new Set());
  }

  for (const dep of dependencies) {
    const taskId = String(dep.task_id);
    const dependsOnId = String(dep.depends_on_task_id);

    if (taskId === dependsOnId) {
      throw new AppError(
        409,
        'CYCLE_DETECTED',
        `Fase tidak boleh bergantung pada dirinya sendiri (${taskId}).`
      );
    }

    if (!taskMap.has(taskId) || !taskMap.has(dependsOnId)) {
      throw new AppError(
        400,
        'INVALID_DEPENDENCY',
        `Referensi ketergantungan tidak ditemukan di proyek ini (${taskId} -> ${dependsOnId}).`
      );
    }

    const succSet = dependentsMap.get(dependsOnId);
    if (!succSet.has(taskId)) {
      succSet.add(taskId);
      predecessorsMap.get(taskId).add(dependsOnId);
      inDegree.set(taskId, inDegree.get(taskId) + 1);
    }
  }

  // Antrean deterministik: urutkan berdasarkan phase_order lalu id
  const compareTaskIds = (a, b) => {
    const ta = taskMap.get(a);
    const tb = taskMap.get(b);
    const orderDiff = (ta?.phase_order ?? 0) - (tb?.phase_order ?? 0);
    if (orderDiff !== 0) return orderDiff;
    return a.localeCompare(b);
  };

  const queue = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(id);
  }
  queue.sort(compareTaskIds);

  const orderedIds = [];
  while (queue.length > 0) {
    const current = queue.shift();
    orderedIds.push(current);

    const nextIds = Array.from(dependentsMap.get(current)).sort(compareTaskIds);
    for (const nextId of nextIds) {
      const nextDeg = inDegree.get(nextId) - 1;
      inDegree.set(nextId, nextDeg);
      if (nextDeg === 0) {
        queue.push(nextId);
      }
    }
    queue.sort(compareTaskIds);
  }

  if (orderedIds.length !== taskMap.size) {
    const cycleNodes = Array.from(inDegree.entries())
      .filter(([, deg]) => deg > 0)
      .map(([id]) => taskMap.get(id)?.title || id);

    throw new AppError(
      409,
      'CYCLE_DETECTED',
      `Siklus ketergantungan (circular dependency) terdeteksi melibatkan: ${cycleNodes.join(', ')}.`
    );
  }

  return {
    orderedIds,
    taskMap,
    predecessorsMap,
    dependentsMap,
  };
}

function normalizeTaskState(task) {
  const startDate = toIsoDateString(task.start_date);
  const durationDays = Number(task.duration_days);
  if (!Number.isInteger(durationDays) || durationDays < 1) {
    throw new AppError(
      400,
      'INVALID_DURATION',
      `Durasi task "${task.title || task.id}" harus bilangan bulat >= 1.`
    );
  }

  return {
    task_id: String(task.id),
    title: task.title || '',
    stakeholder_id: task.stakeholder_id ?? null,
    phase_order: Number(task.phase_order ?? 0),
    status: task.status || 'NOT_STARTED',
    previous_start_date: startDate,
    previous_duration_days: durationDays,
    previous_end_date: computeInclusiveEndDate(startDate, durationDays),
    proposed_start_date: startDate,
    proposed_duration_days: durationDays,
    proposed_end_date: computeInclusiveEndDate(startDate, durationDays),
  };
}

function runForwardPropagation({ orderedIds, stateMap, predecessorsMap, rootTaskId }) {
  for (const taskId of orderedIds) {
    const node = stateMap.get(taskId);
    const preds = predecessorsMap.get(taskId);

    if (taskId !== rootTaskId && preds && preds.size > 0) {
      let earliestAllowedStart = null;
      let maxPredShift = 0;

      for (const predId of preds) {
        const pred = stateMap.get(predId);
        const minStartAfterPred = addDaysUtc(pred.proposed_end_date, 1);
        earliestAllowedStart = earliestAllowedStart
          ? maxIsoDate(earliestAllowedStart, minStartAfterPred)
          : minStartAfterPred;

        const predShift = diffDaysUtc(pred.previous_end_date, pred.proposed_end_date);
        if (predShift > maxPredShift) {
          maxPredShift = predShift;
        }
      }

      if (earliestAllowedStart) {
        // Menghormati slack/float & mencegah double-shifting pada grafik diamond:
        // node hanya bergeser jika start awalnya lebih awal dari akhir predecessor + 1 hari.
        const nextStart = maxIsoDate(node.previous_start_date, earliestAllowedStart);
        node.proposed_start_date = nextStart;
        node.proposed_end_date = computeInclusiveEndDate(nextStart, node.proposed_duration_days);

        const actualShift = diffDaysUtc(node.previous_end_date, node.proposed_end_date);
        node.slack_absorbed_days = Math.max(0, maxPredShift - actualShift);
      }
    } else if (taskId === rootTaskId) {
      node.slack_absorbed_days = 0;
    } else {
      node.slack_absorbed_days = 0;
    }
  }
}

function buildCascadeResult({
  orderedIds,
  stateMap,
  rootTaskId,
  delayDaysForDirectCost,
  dailyOperationalCost,
}) {
  const costRate = Number(dailyOperationalCost) || 0;
  const allTasksProjected = [];
  const affectedTasks = [];

  let projectPrevEnd = null;
  let projectPropEnd = null;
  let maxShiftDays = 0;

  for (const taskId of orderedIds) {
    const node = stateMap.get(taskId);
    const shiftDays = diffDaysUtc(node.previous_end_date, node.proposed_end_date);
    const changed =
      node.proposed_start_date !== node.previous_start_date ||
      node.proposed_duration_days !== node.previous_duration_days;

    projectPrevEnd = projectPrevEnd
      ? maxIsoDate(projectPrevEnd, node.previous_end_date)
      : node.previous_end_date;
    projectPropEnd = projectPropEnd
      ? maxIsoDate(projectPropEnd, node.proposed_end_date)
      : node.proposed_end_date;

    const item = {
      task_id: node.task_id,
      title: node.title,
      stakeholder_id: node.stakeholder_id,
      phase_order: node.phase_order,
      is_root_cause: node.task_id === rootTaskId,
      previous_start_date: node.previous_start_date,
      previous_duration_days: node.previous_duration_days,
      previous_end_date: node.previous_end_date,
      proposed_start_date: node.proposed_start_date,
      proposed_duration_days: node.proposed_duration_days,
      proposed_end_date: node.proposed_end_date,
      shift_days: shiftDays,
      slack_absorbed_days: node.slack_absorbed_days ?? 0,
    };

    allTasksProjected.push(item);

    if (changed) {
      affectedTasks.push(item);
      if (shiftDays > maxShiftDays) {
        maxShiftDays = shiftDays;
      }
    }
  }

  const projectEndShiftDays =
    projectPrevEnd && projectPropEnd ? diffDaysUtc(projectPrevEnd, projectPropEnd) : 0;

  const directTaskCostRisk = Number((Math.max(0, delayDaysForDirectCost) * costRate).toFixed(2));
  const estimatedCostImpact = Number((Math.max(0, maxShiftDays) * costRate).toFixed(2));

  return {
    root_task: allTasksProjected.find((t) => t.task_id === rootTaskId) || null,
    affected_tasks: affectedTasks,
    all_tasks_projected: allTasksProjected,
    summary: {
      affected_task_count: affectedTasks.length,
      max_shift_days: maxShiftDays,
      project_previous_end_date: projectPrevEnd,
      project_proposed_end_date: projectPropEnd,
      project_end_shift_days: projectEndShiftDays,
      daily_operational_cost: Number(costRate.toFixed(2)),
      direct_task_cost_risk: directTaskCostRisk,
      estimated_cost_impact: estimatedCostImpact,
    },
  };
}

/**
 * Menghitung efek domino keterlambatan (slippage) secara deterministik.
 * - delayMode: 'auto' | 'extend_duration' | 'shift_start'
 *   Pada mode 'auto': fase NOT_STARTED digeser start_date-nya; fase IN_PROGRESS/DELAYED/COMPLETED
 *   diperpanjang duration_days-nya (karena pekerjaan sudah dimulai).
 */
export function computeSlippageCascade({
  tasks,
  dependencies = [],
  delayedTaskId,
  delayDays,
  dailyOperationalCost = 0,
  delayMode = 'auto',
}) {
  if (!Number.isInteger(delayDays) || delayDays < 0) {
    throw new AppError(400, 'INVALID_DELAY_DAYS', 'delay_days harus berupa bilangan bulat >= 0.');
  }

  const { orderedIds, predecessorsMap } = validateDagAndTopoSort(tasks, dependencies);
  const stateMap = new Map();
  for (const task of tasks) {
    stateMap.set(String(task.id), normalizeTaskState(task));
  }

  const rootId = String(delayedTaskId);
  const rootNode = stateMap.get(rootId);
  if (!rootNode) {
    throw new AppError(404, 'TASK_NOT_FOUND', `Task dengan id ${rootId} tidak ditemukan di proyek.`);
  }

  if (delayDays > 0) {
    const resolvedMode =
      delayMode === 'auto'
        ? rootNode.status === 'NOT_STARTED'
          ? 'shift_start'
          : 'extend_duration'
        : delayMode;

    if (resolvedMode === 'shift_start') {
      rootNode.proposed_start_date = addDaysUtc(rootNode.previous_start_date, delayDays);
      rootNode.proposed_end_date = computeInclusiveEndDate(
        rootNode.proposed_start_date,
        rootNode.proposed_duration_days
      );
    } else {
      rootNode.proposed_duration_days = rootNode.previous_duration_days + delayDays;
      rootNode.proposed_end_date = computeInclusiveEndDate(
        rootNode.proposed_start_date,
        rootNode.proposed_duration_days
      );
    }
  }

  runForwardPropagation({
    orderedIds,
    stateMap,
    predecessorsMap,
    rootTaskId: rootId,
  });

  return buildCascadeResult({
    orderedIds,
    stateMap,
    rootTaskId: rootId,
    delayDaysForDirectCost: delayDays,
    dailyOperationalCost,
  });
}

/**
 * Menghitung efek domino saat PM melakukan inline quick-edit (start_date / duration_days)
 * dengan opsi auto_cascade = true.
 */
export function computeCascadeFromEditedTask({
  tasks,
  dependencies = [],
  editedTaskId,
  newStartDate,
  newDurationDays,
  dailyOperationalCost = 0,
}) {
  const { orderedIds, predecessorsMap } = validateDagAndTopoSort(tasks, dependencies);
  const stateMap = new Map();
  for (const task of tasks) {
    stateMap.set(String(task.id), normalizeTaskState(task));
  }

  const rootId = String(editedTaskId);
  const rootNode = stateMap.get(rootId);
  if (!rootNode) {
    throw new AppError(404, 'TASK_NOT_FOUND', `Task dengan id ${rootId} tidak ditemukan di proyek.`);
  }

  if (newStartDate !== undefined) {
    rootNode.proposed_start_date = toIsoDateString(newStartDate);
  }
  if (newDurationDays !== undefined) {
    const dur = Number(newDurationDays);
    if (!Number.isInteger(dur) || dur < 1) {
      throw new AppError(400, 'INVALID_DURATION', 'duration_days harus bilangan bulat >= 1.');
    }
    rootNode.proposed_duration_days = dur;
  }
  rootNode.proposed_end_date = computeInclusiveEndDate(
    rootNode.proposed_start_date,
    rootNode.proposed_duration_days
  );

  runForwardPropagation({
    orderedIds,
    stateMap,
    predecessorsMap,
    rootTaskId: rootId,
  });

  const directShift = Math.max(0, diffDaysUtc(rootNode.previous_end_date, rootNode.proposed_end_date));

  return buildCascadeResult({
    orderedIds,
    stateMap,
    rootTaskId: rootId,
    delayDaysForDirectCost: directShift,
    dailyOperationalCost,
  });
}

/**
 * Critical Path Method (CPM) deterministik menggunakan Forward Pass + Backward Pass
 * pada kalender inklusif UTC. Mengembalikan total_float_days dan is_critical (float === 0)
 * untuk setiap fase pekerjaan.
 */
export function computeCriticalPath({ tasks = [], dependencies = [] }) {
  const byTaskId = new Map();
  if (!Array.isArray(tasks) || tasks.length === 0) {
    return { byTaskId, criticalTaskIds: [], projectFinishDate: null };
  }

  const { orderedIds, taskMap, predecessorsMap, dependentsMap } = validateDagAndTopoSort(
    tasks,
    dependencies
  );

  // Forward Pass: hitung Earliest Start (ES) & Earliest Finish (EF)
  const earliest = new Map();
  let projectFinishDate = null;

  for (const id of orderedIds) {
    const t = taskMap.get(id);
    const dur = Math.max(1, Number(t.duration_days || 1));
    let es = toIsoDateString(t.start_date);

    const preds = predecessorsMap.get(id);
    if (preds && preds.size > 0) {
      for (const predId of preds) {
        const predEf = earliest.get(predId).ef;
        const requiredStart = addDaysUtc(predEf, 1);
        es = maxIsoDate(es, requiredStart);
      }
    }

    const ef = computeInclusiveEndDate(es, dur);
    earliest.set(id, { es, ef, duration_days: dur });
    projectFinishDate = projectFinishDate ? maxIsoDate(projectFinishDate, ef) : ef;
  }

  // Backward Pass: hitung Latest Finish (LF), Latest Start (LS), & Total Float
  const latest = new Map();
  for (let i = orderedIds.length - 1; i >= 0; i -= 1) {
    const id = orderedIds[i];
    const { es, ef, duration_days: dur } = earliest.get(id);
    const succs = dependentsMap.get(id);

    let lf = projectFinishDate;
    if (succs && succs.size > 0) {
      let minRequiredFinish = null;
      for (const succId of succs) {
        const succLs = latest.get(succId).ls;
        const requiredFinish = addDaysUtc(succLs, -1);
        minRequiredFinish = minRequiredFinish
          ? minIsoDate(minRequiredFinish, requiredFinish)
          : requiredFinish;
      }
      if (minRequiredFinish) {
        lf = minRequiredFinish;
      }
    }

    const ls = addDaysUtc(lf, -(dur - 1));
    const totalFloatDays = Math.max(0, diffDaysUtc(es, ls));
    const isCritical = totalFloatDays === 0;

    latest.set(id, { ls, lf });
    byTaskId.set(id, {
      earliest_start: es,
      earliest_finish: ef,
      latest_start: ls,
      latest_finish: lf,
      total_float_days: totalFloatDays,
      is_critical: isCritical,
    });
  }

  const criticalTaskIds = orderedIds.filter((id) => byTaskId.get(id)?.is_critical);

  return {
    byTaskId,
    criticalTaskIds,
    projectFinishDate,
  };
}
