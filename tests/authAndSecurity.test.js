import test from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';

const {
  generateSessionToken,
  hashPassword,
  hashSessionToken,
  verifyPassword,
} = await import('../src/utils/password.js');
const { parseCookies } = await import('../src/middleware/auth.js');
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

test('password utils: scrypt hash & timing-safe verify bekerja akurat', async () => {
  const hash = await hashPassword('RahasiaProyek123!');
  assert.match(hash, /^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/);

  assert.equal(await verifyPassword('RahasiaProyek123!', hash), true);
  assert.equal(await verifyPassword('SalahPassword', hash), false);
  assert.equal(await verifyPassword('RahasiaProyek123!', 'invalid-hash'), false);

  const token = generateSessionToken();
  assert.ok(token.length >= 40);
  assert.match(hashSessionToken(token), /^[0-9a-f]{64}$/);
});

test('auth middleware: parseCookies aman dan endpoint privat menolak akses tanpa login (401)', async () => {
  const parsed = parseCookies('foo=bar; civil2pm_session=tok_12345; theme=steel');
  assert.equal(parsed.civil2pm_session, 'tok_12345');

  const endpoints = [
    ['GET', '/api/projects'],
    ['POST', '/api/projects'],
    ['DELETE', '/api/projects/11111111-1111-4111-8111-111111111101'],
    ['POST', '/api/demo/reset'],
    ['POST', '/api/agent/initiate'],
    ['POST', '/api/agent/projects/11111111-1111-4111-8111-111111111101/command'],
    ['GET', '/api/admin/users'],
    ['POST', '/api/admin/users'],
    ['GET', '/api/admin/projects'],
    ['POST', '/api/projects/11111111-1111-4111-8111-111111111101/notices/11111111-1111-4111-8111-111111111102/acknowledge'],
  ];

  for (const [method, path] of endpoints) {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: method === 'GET' ? {} : { 'Content-Type': 'application/json' },
      body: method === 'GET' ? undefined : JSON.stringify({}),
    });
    assert.equal(res.status, 401, `${method} ${path} wajib menolak tanpa login`);
    const body = await res.json();
    assert.equal(body.error.code, 'UNAUTHORIZED');
  }
});

test('CSRF & Auth Validation: menolak Origin lintas situs (403) dan validasi Zod register (400)', async () => {
  const csrfRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://evil-attacker.example',
    },
    body: JSON.stringify({ email: 'a@b.com', password: 'password123' }),
  });
  assert.equal(csrfRes.status, 403);
  const csrfJson = await csrfRes.json();
  assert.equal(csrfJson.error.code, 'CSRF_FORBIDDEN');

  const shortPwd = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      full_name: 'Budi',
      email: 'budi@konstruksi.id',
      password: '123',
    }),
  });
  assert.equal(shortPwd.status, 400);
  const shortPwdJson = await shortPwd.json();
  assert.equal(shortPwdJson.error.code, 'VALIDATION_ERROR');

  const adminReg = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      full_name: 'Intruder',
      email: 'intruder@example.com',
      password: 'StrongPassword123!',
      role: 'ADMIN',
    }),
  });
  assert.equal(adminReg.status, 400);

  const badDemoRole = await fetch(`${baseUrl}/api/auth/demo-login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ role: 'SUPERROOT' }),
  });
  assert.equal(badDemoRole.status, 400);
});
