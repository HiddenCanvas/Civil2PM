import test from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';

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

test('HTTP Contract: 404 API mengembalikan amplop error seragam & CSP mengizinkan CDN', async () => {
  const res = await fetch(`${baseUrl}/api/tidak-ada`);
  assert.equal(res.status, 404);

  const csp = res.headers.get('content-security-policy') || '';
  assert.match(csp, /cdn\.tailwindcss\.com/);
  assert.match(csp, /cdn\.jsdelivr\.net/);

  const body = await res.json();
  assert.equal(body.success, false);
  assert.equal(body.data, null);
  assert.equal(body.meta, null);
  assert.equal(body.error.code, 'NOT_FOUND');
});

test('HTTP Contract: validasi Zod menolak UUID, tanggal tidak valid, dan missing version', async () => {
  const badUuid = await fetch(`${baseUrl}/api/projects/bukan-uuid/workspace`);
  assert.equal(badUuid.status, 400);
  const badUuidJson = await badUuid.json();
  assert.equal(badUuidJson.error.code, 'VALIDATION_ERROR');

  const badDate = await fetch(`${baseUrl}/api/projects`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      project_type_code: 'PERUMAHAN',
      name: 'Tes Tanggal',
      unit_spec: '5 Unit',
      start_date: '2027-02-30',
    }),
  });
  assert.equal(badDate.status, 400);
  const badDateJson = await badDate.json();
  assert.equal(badDateJson.error.code, 'VALIDATION_ERROR');

  const missingVersion = await fetch(
    `${baseUrl}/api/projects/11111111-1111-4111-8111-111111111101/tasks/33333333-3333-4333-8333-333333333301`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Tanpa Version' }),
    }
  );
  assert.equal(missingVersion.status, 400);
  const missingVersionJson = await missingVersion.json();
  assert.equal(missingVersionJson.error.code, 'VALIDATION_ERROR');

  const noContact = await fetch(
    `${baseUrl}/api/projects/11111111-1111-4111-8111-111111111101/stakeholders`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Kontak Kosong',
        category: 'EXTERNAL',
        role_title: 'Subkon',
      }),
    }
  );
  assert.equal(noContact.status, 400);
  const noContactJson = await noContact.json();
  assert.equal(noContactJson.error.code, 'VALIDATION_ERROR');
});

test('Frontend Static Serving: dashboard, /owner/:token, CSS .bar-ghost, dan DOMPurify tersedia', async () => {
  const indexRes = await fetch(`${baseUrl}/`);
  assert.equal(indexRes.status, 200);
  const indexHtml = await indexRes.text();
  assert.match(indexHtml, /civil2pmWorkspace/);
  assert.match(indexHtml, /frappe-gantt/);
  assert.match(indexHtml, /apexcharts/);
  assert.match(indexHtml, /dompurify/);

  const ownerRes = await fetch(`${baseUrl}/owner/melati-residence-demo-2026`);
  assert.equal(ownerRes.status, 200);
  const ownerHtml = await ownerRes.text();
  assert.match(ownerHtml, /civil2pmOwner/);
  assert.match(ownerHtml, /dompurify/);

  const cssRes = await fetch(`${baseUrl}/css/app.css`);
  assert.equal(cssRes.status, 200);
  const cssText = await cssRes.text();
  assert.match(cssText, /\.bar-ghost/);
});
