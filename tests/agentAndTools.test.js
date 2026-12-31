import test from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
// Pastikan test tidak memanggil API eksternal sungguhan
process.env.GEMINI_API_KEY = 'your_gemini_api_key';
process.env.GROQ_API_KEY = 'your_groq_api_key';

const { TOOL_JSON_SCHEMAS, validateToolArgs } = await import('../src/tools/schemas.js');
const { isConfiguredSecret } = await import('../src/services/llmAdapter.service.js');
const { buildFallbackReportMarkdown } = await import('../src/services/report.service.js');
const { default: app } = await import('../src/app.js');

let server;
let baseUrl;

test.before(async () => {
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

test('tools/schemas: seluruh 8 tool terdaftar dan Zod guardrail bekerja ketat', () => {
  const expectedTools = [
    'create_project_wbs',
    'extract_slippage_intent',
    'send_internal_reminder',
    'propose_schedule_resync',
    'draft_external_notice',
    'update_project_wbs',
    'generate_status_report',
    'plan_pm_command',
  ];

  for (const name of expectedTools) {
    assert.ok(TOOL_JSON_SCHEMAS[name], `Tool ${name} wajib terdaftar`);
  }

  // Valid create_project_wbs
  const wbs = validateToolArgs('create_project_wbs', {
    tasks: [
      { temp_key: 'galian', title: 'Pekerjaan Galian', duration_days: 4, depends_on_keys: [] },
      { temp_key: 'pondasi', title: 'Pekerjaan Pondasi', duration_days: 7, depends_on_keys: ['galian'] },
      { temp_key: 'dinding', title: 'Pekerjaan Pasang Bata', duration_days: 8, depends_on_keys: ['pondasi'] },
    ],
  });
  assert.equal(wbs.tasks.length, 3);

  // Invalid temp_key (mengandung huruf kapital / spasi)
  assert.throws(
    () =>
      validateToolArgs('create_project_wbs', {
        tasks: [
          { temp_key: 'Invalid Key!', title: 'Galian', duration_days: 4, depends_on_keys: [] },
          { temp_key: 'pondasi', title: 'Pondasi', duration_days: 5, depends_on_keys: [] },
          { temp_key: 'atap', title: 'Atap', duration_days: 5, depends_on_keys: [] },
        ],
      }),
    (err) => err.statusCode === 422 && err.code === 'INVALID_TOOL_OUTPUT'
  );

  // Valid plan_pm_command (multi-aksi DB)
  const cmd = validateToolArgs('plan_pm_command', {
    intent_type: 'WORKSPACE_MUTATION',
    summary: 'Mengubah biaya operasional harian menjadi Rp 2.000.000 dan menambah fase Instalasi Pagar.',
    clarification_question: null,
    project_updates: {
      daily_operational_cost: 2000000,
      target_end_date: '2027-02-20',
    },
    stakeholder_actions: null,
    wbs_changes: {
      change_summary: 'Menambah fase Instalasi Pagar 5 hari.',
      add_tasks: [
        {
          temp_key: 'instalasi_pagar',
          title: 'Instalasi Pagar Keliling',
          duration_days: 5,
          depends_on_task_ids: ['33333333-3333-4333-8333-333333333305'],
          depends_on_keys: [],
        },
      ],
      update_tasks: null,
      remove_task_ids: null,
    },
    also_generate_report: false,
  });
  assert.equal(cmd.project_updates.daily_operational_cost, 2000000);
  assert.equal(cmd.wbs_changes.add_tasks.length, 1);

  // Invalid extract_slippage_intent (delay_days negatif)
  assert.throws(
    () =>
      validateToolArgs('extract_slippage_intent', {
        matched_task_id: '33333333-3333-4333-8333-333333333302',
        delay_days: -3,
        reason_summary: 'Hujan',
        urgency_level: 'HIGH',
        needs_clarification: false,
      }),
    (err) => err.statusCode === 422 && err.code === 'INVALID_TOOL_OUTPUT'
  );
});

test('llmAdapter: isConfiguredSecret membedakan placeholder vs key asli', () => {
  assert.equal(isConfiguredSecret(undefined), false);
  assert.equal(isConfiguredSecret(''), false);
  assert.equal(isConfiguredSecret('your_gemini_api_key'), false);
  assert.equal(isConfiguredSecret('placeholder_key'), false);
  assert.equal(isConfiguredSecret(['AIza', 'SyTestConfiguredKey12345'].join('')), true);
});

test('reportService: template fallback deterministik merender metrik akurat', () => {
  const md = buildFallbackReportMarkdown({
    project: {
      name: 'Klaster Melati Residence',
      project_type_label: 'Perumahan / Klaster',
      unit_spec: '5 Unit Tipe 45/90',
      target_end_date: '2027-02-05',
    },
    metrics: {
      completed_count: 1,
      in_progress_count: 1,
      delayed_count: 0,
      not_started_count: 3,
      overall_progress_pct: 29,
      planned_end_date: '2027-02-02',
      days_over_target: 0,
      pending_approval_count: 0,
    },
    tasks: [
      {
        title: 'Pekerjaan Pondasi & Sloof Blok A',
        status: 'IN_PROGRESS',
        progress_pct: 45,
        start_date: '2027-01-06',
        end_date: '2027-01-12',
      },
    ],
    recentIncidents: [],
  });

  assert.match(md, /Klaster Melati Residence/);
  assert.match(md, /29\.00%/);
  assert.match(md, /Pekerjaan Pondasi & Sloof Blok A/);
});

test('HTTP Contract Tahap 3: endpoint AI Agent & Approval Gate menolak akses tanpa sesi (401)', async () => {
  const unauthIncident = await fetch(
    `${baseUrl}/api/agent/projects/11111111-1111-4111-8111-111111111101/report-incident`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ raw_text: 'Hujan deras 3 hari, pondasi mundur 4 hari' }),
    }
  );
  assert.equal(unauthIncident.status, 401);
  const unauthIncidentJson = await unauthIncident.json();
  assert.equal(unauthIncidentJson.error.code, 'UNAUTHORIZED');

  const unauthDecision = await fetch(
    `${baseUrl}/api/projects/11111111-1111-4111-8111-111111111101/approvals/44444444-4444-4444-8444-444444444401/decision`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision: 'APPROVE' }),
    }
  );
  assert.equal(unauthDecision.status, 401);
  const unauthDecisionJson = await unauthDecision.json();
  assert.equal(unauthDecisionJson.error.code, 'UNAUTHORIZED');

  const unauthInitiate = await fetch(`${baseUrl}/api/agent/initiate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      project_type_code: 'PERUMAHAN',
      name: 'Klaster Uji Coba',
      unit_spec: '3 Unit Tipe 36/72',
      start_date: '2027-01-10',
      daily_operational_cost: 1200000,
    }),
  });
  assert.equal(unauthInitiate.status, 401);
  const unauthInitiateJson = await unauthInitiate.json();
  assert.equal(unauthInitiateJson.error.code, 'UNAUTHORIZED');
});
