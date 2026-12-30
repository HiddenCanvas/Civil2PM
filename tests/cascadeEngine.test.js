import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeCascadeFromEditedTask,
  computeCriticalPath,
  computeSlippageCascade,
  validateDagAndTopoSort,
} from '../src/services/cascadeEngine.service.js';

const melatiTasks = [
  { id: 't1', phase_order: 1, title: 'Galian', start_date: '2027-01-02', duration_days: 4, status: 'COMPLETED' },
  { id: 't2', phase_order: 2, title: 'Pondasi', start_date: '2027-01-06', duration_days: 7, status: 'IN_PROGRESS' },
  { id: 't3', phase_order: 3, title: 'Pasang Bata', start_date: '2027-01-13', duration_days: 8, status: 'NOT_STARTED' },
  { id: 't4', phase_order: 4, title: 'Rangka Atap', start_date: '2027-01-21', duration_days: 6, status: 'NOT_STARTED' },
  { id: 't5', phase_order: 5, title: 'Finishing', start_date: '2027-01-27', duration_days: 7, status: 'NOT_STARTED' },
];

const melatiDeps = [
  { task_id: 't2', depends_on_task_id: 't1' },
  { task_id: 't3', depends_on_task_id: 't2' },
  { task_id: 't4', depends_on_task_id: 't3' },
  { task_id: 't5', depends_on_task_id: 't4' },
];

test('cascadeEngine: skenario demo Klaster Melati Residence (Pondasi mundur 4 hari)', () => {
  const result = computeSlippageCascade({
    tasks: melatiTasks,
    dependencies: melatiDeps,
    delayedTaskId: 't2',
    delayDays: 4,
    dailyOperationalCost: 1_500_000,
  });

  assert.equal(result.summary.affected_task_count, 4);
  assert.equal(result.summary.max_shift_days, 4);
  assert.equal(result.summary.direct_task_cost_risk, 6_000_000);
  assert.equal(result.summary.estimated_cost_impact, 6_000_000);
  assert.equal(result.summary.project_previous_end_date, '2027-02-02');
  assert.equal(result.summary.project_proposed_end_date, '2027-02-06');

  // Pondasi sedang IN_PROGRESS -> durasi diperpanjang 7 -> 11 hari (start tetap)
  const pondasi = result.affected_tasks.find((t) => t.task_id === 't2');
  assert.equal(pondasi.proposed_start_date, '2027-01-06');
  assert.equal(pondasi.proposed_duration_days, 11);
  assert.equal(pondasi.proposed_end_date, '2027-01-16');

  // Pasang Bata geser +4 hari (13 Jan -> 17 Jan)
  const bata = result.affected_tasks.find((t) => t.task_id === 't3');
  assert.equal(bata.proposed_start_date, '2027-01-17');
  assert.equal(bata.proposed_duration_days, 8);
  assert.equal(bata.proposed_end_date, '2027-01-24');

  // Finishing berakhir 2027-02-06
  const finishing = result.affected_tasks.find((t) => t.task_id === 't5');
  assert.equal(finishing.proposed_start_date, '2027-01-31');
  assert.equal(finishing.proposed_end_date, '2027-02-06');
});

test('cascadeEngine: grafik diamond (A->B, A->C, B->D, C->D) bebas double-shifting', () => {
  const diamondTasks = [
    { id: 'A', phase_order: 1, title: 'A', start_date: '2027-01-01', duration_days: 5, status: 'IN_PROGRESS' }, // end Jan 05
    { id: 'B', phase_order: 2, title: 'B', start_date: '2027-01-06', duration_days: 4, status: 'NOT_STARTED' }, // end Jan 09
    { id: 'C', phase_order: 3, title: 'C', start_date: '2027-01-06', duration_days: 6, status: 'NOT_STARTED' }, // end Jan 11
    { id: 'D', phase_order: 4, title: 'D', start_date: '2027-01-12', duration_days: 3, status: 'NOT_STARTED' }, // end Jan 14
  ];
  const diamondDeps = [
    { task_id: 'B', depends_on_task_id: 'A' },
    { task_id: 'C', depends_on_task_id: 'A' },
    { task_id: 'D', depends_on_task_id: 'B' },
    { task_id: 'D', depends_on_task_id: 'C' },
  ];

  const result = computeSlippageCascade({
    tasks: diamondTasks,
    dependencies: diamondDeps,
    delayedTaskId: 'A',
    delayDays: 3,
    dailyOperationalCost: 1_000_000,
  });

  // A selesai Jan 08 -> B Jan 09-12, C Jan 09-14 -> D harus mulai Jan 15 (geser +3, BUKAN +6!)
  const nodeD = result.affected_tasks.find((t) => t.task_id === 'D');
  assert.equal(nodeD.proposed_start_date, '2027-01-15');
  assert.equal(nodeD.proposed_end_date, '2027-01-17');
  assert.equal(nodeD.shift_days, 3);
  assert.equal(result.summary.max_shift_days, 3);
});

test('cascadeEngine: menghormati jeda waktu (slack/float) penuh dan parsial', () => {
  const slackTasks = [
    { id: 'A', phase_order: 1, title: 'A', start_date: '2027-01-01', duration_days: 4, status: 'IN_PROGRESS' }, // end Jan 04
    { id: 'B', phase_order: 2, title: 'B', start_date: '2027-01-08', duration_days: 4, status: 'NOT_STARTED' }, // slack 3 hari (Jan 05-07)
    { id: 'C', phase_order: 3, title: 'C', start_date: '2027-01-15', duration_days: 3, status: 'NOT_STARTED' }, // slack 3 hari lagi
  ];
  const slackDeps = [
    { task_id: 'B', depends_on_task_id: 'A' },
    { task_id: 'C', depends_on_task_id: 'B' },
  ];

  // Delay 2 hari terserap penuh oleh slack 3 hari milik B
  const absorbed = computeSlippageCascade({
    tasks: slackTasks,
    dependencies: slackDeps,
    delayedTaskId: 'A',
    delayDays: 2,
  });
  assert.equal(absorbed.affected_tasks.length, 1);
  assert.equal(absorbed.affected_tasks[0].task_id, 'A');

  // Delay 5 hari: 3 hari terserap slack B, sisa 2 hari menggeser B, dan terserap penuh slack C
  const partial = computeSlippageCascade({
    tasks: slackTasks,
    dependencies: slackDeps,
    delayedTaskId: 'A',
    delayDays: 5,
  });
  const bProj = partial.affected_tasks.find((t) => t.task_id === 'B');
  assert.equal(bProj.proposed_start_date, '2027-01-10');
  assert.equal(bProj.shift_days, 2);
  assert.equal(bProj.slack_absorbed_days, 3);
  assert.equal(partial.affected_tasks.find((t) => t.task_id === 'C'), undefined);
});

test('cascadeEngine: menolak siklus melingkar & self-dependency dengan 409 CYCLE_DETECTED', () => {
  const cyclicTasks = [
    { id: '1', phase_order: 1, title: 'Fase 1', start_date: '2027-01-01', duration_days: 3 },
    { id: '2', phase_order: 2, title: 'Fase 2', start_date: '2027-01-04', duration_days: 3 },
    { id: '3', phase_order: 3, title: 'Fase 3', start_date: '2027-01-07', duration_days: 3 },
  ];
  const cycleDeps = [
    { task_id: '2', depends_on_task_id: '1' },
    { task_id: '3', depends_on_task_id: '2' },
    { task_id: '1', depends_on_task_id: '3' },
  ];

  assert.throws(
    () => validateDagAndTopoSort(cyclicTasks, cycleDeps),
    (err) => err.statusCode === 409 && err.code === 'CYCLE_DETECTED'
  );

  assert.throws(
    () => validateDagAndTopoSort(cyclicTasks, [{ task_id: '1', depends_on_task_id: '1' }]),
    (err) => err.statusCode === 409 && err.code === 'CYCLE_DETECTED'
  );
});

test('cascadeEngine: inline quick-edit dengan auto_cascade menggeser fase turunan', () => {
  const res = computeCascadeFromEditedTask({
    tasks: melatiTasks,
    dependencies: melatiDeps,
    editedTaskId: 't3',
    newStartDate: '2027-01-15',
    newDurationDays: 8,
    dailyOperationalCost: 1_500_000,
  });

  // t3 mulai Jan 15 -> selesai Jan 22 (+2 hari) -> t4 geser ke Jan 23-28 -> t5 geser ke Jan 29-Feb 04
  assert.equal(res.summary.affected_task_count, 3);
  assert.equal(res.affected_tasks.find((t) => t.task_id === 't4').proposed_start_date, '2027-01-23');
  assert.equal(res.affected_tasks.find((t) => t.task_id === 't5').proposed_end_date, '2027-02-04');
});

test('cascadeEngine: CPM computeCriticalPath membedakan Jalur Kritis (float=0) vs cabang non-kritis (float>0)', () => {
  const tasks = [
    { id: 'A', phase_order: 1, title: 'Pondasi', start_date: '2027-01-02', duration_days: 4 },
    { id: 'B', phase_order: 2, title: 'Struktur Utama', start_date: '2027-01-06', duration_days: 6 },
    { id: 'C', phase_order: 3, title: 'Pagar Samping', start_date: '2027-01-06', duration_days: 2 },
    { id: 'D', phase_order: 4, title: 'Serah Terima', start_date: '2027-01-12', duration_days: 2 },
  ];
  const deps = [
    { task_id: 'B', depends_on_task_id: 'A' },
    { task_id: 'C', depends_on_task_id: 'A' },
    { task_id: 'D', depends_on_task_id: 'B' },
    { task_id: 'D', depends_on_task_id: 'C' },
  ];

  const cpm = computeCriticalPath({ tasks, dependencies: deps });
  assert.equal(cpm.projectFinishDate, '2027-01-13');
  assert.deepEqual(cpm.criticalTaskIds, ['A', 'B', 'D']);
  assert.equal(cpm.byTaskId.get('A').is_critical, true);
  assert.equal(cpm.byTaskId.get('A').total_float_days, 0);
  assert.equal(cpm.byTaskId.get('B').is_critical, true);
  assert.equal(cpm.byTaskId.get('C').is_critical, false);
  assert.equal(cpm.byTaskId.get('C').total_float_days, 4);
  assert.equal(cpm.byTaskId.get('D').is_critical, true);
});
