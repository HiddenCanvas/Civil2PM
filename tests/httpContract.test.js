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

test('HTTP Contract: validasi Zod pada public route & proteksi auth 401 pada route privat', async () => {
  const badToken = await fetch(`${baseUrl}/api/public/owner/bad!token`);
  assert.equal(badToken.status, 400);
  const badTokenJson = await badToken.json();
  assert.equal(badTokenJson.error.code, 'VALIDATION_ERROR');

  const unauthWorkspace = await fetch(`${baseUrl}/api/projects/11111111-1111-4111-8111-111111111101/workspace`);
  assert.equal(unauthWorkspace.status, 401);
  const unauthJson = await unauthWorkspace.json();
  assert.equal(unauthJson.error.code, 'UNAUTHORIZED');
});

test('Frontend Static Serving: / langsung menampilkan Login, /workspace memuat PM dashboard, /demo & /owner/:token tersedia', async () => {
  const rootRes = await fetch(`${baseUrl}/`);
  assert.equal(rootRes.status, 200);
  const rootHtml = await rootRes.text();
  assert.match(rootHtml, /civil2pmLogin/);
  assert.doesNotMatch(rootHtml, /civil2pmWorkspace/);
  assert.doesNotMatch(rootHtml, /pengawas@civil2pm\.app/);

  const wsRes = await fetch(`${baseUrl}/workspace`);
  assert.equal(wsRes.status, 200);
  const wsHtml = await wsRes.text();
  assert.match(wsHtml, /civil2pmWorkspace/);
  assert.match(wsHtml, /frappe-gantt/);
  assert.match(wsHtml, /apexcharts/);
  assert.match(wsHtml, /dompurify/);

  const ownerRes = await fetch(`${baseUrl}/owner/melati-residence-demo-2026`);
  assert.equal(ownerRes.status, 200);
  const ownerHtml = await ownerRes.text();
  assert.match(ownerHtml, /civil2pmOwner/);
  assert.match(ownerHtml, /dompurify/);

  const loginRes = await fetch(`${baseUrl}/login`);
  assert.equal(loginRes.status, 200);
  const loginHtml = await loginRes.text();
  assert.match(loginHtml, /civil2pmLogin/);
  assert.doesNotMatch(loginHtml, /pengawas@civil2pm\.app/);

  const registerRes = await fetch(`${baseUrl}/register`);
  assert.equal(registerRes.status, 200);
  const registerHtml = await registerRes.text();
  assert.match(registerHtml, /civil2pmRegister/);
  assert.doesNotMatch(registerHtml, /id="role"/);

  const demoRes = await fetch(`${baseUrl}/demo`);
  assert.equal(demoRes.status, 200);
  const demoHtml = await demoRes.text();
  assert.match(demoHtml, /civil2pmDemo/);
  assert.match(demoHtml, /pengawas@civil2pm\.app/);
  assert.match(demoHtml, /admin@civil2pm\.app/);

  for (const [portalPath, expectedRole] of [
    ['/portal/supervisor', 'SUPERVISOR'],
    ['/portal/owner', 'OWNER'],
    ['/portal/contractor', 'CONTRACTOR'],
  ]) {
    const pRes = await fetch(`${baseUrl}${portalPath}`);
    assert.equal(pRes.status, 200, `${portalPath} harus mengembalikan 200`);
    const pHtml = await pRes.text();
    assert.match(pHtml, new RegExp(`civil2pmPortal\\('${expectedRole}'`));
  }

  const adminRes = await fetch(`${baseUrl}/portal/admin`);
  assert.equal(adminRes.status, 200);
  const adminHtml = await adminRes.text();
  assert.match(adminHtml, /civil2pmAdmin/);

  const cssRes = await fetch(`${baseUrl}/css/app.css`);
  assert.equal(cssRes.status, 200);
  const cssText = await cssRes.text();
  assert.match(cssText, /\.bar-ghost/);
});
