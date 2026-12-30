import { query, withTransaction } from '../config/db.js';
import { env } from '../config/env.js';
import { AppError } from '../utils/apiResponse.js';
import {
  generateSessionToken,
  hashPassword,
  hashSessionToken,
  verifyPassword,
} from '../utils/password.js';

export const SESSION_COOKIE_NAME = 'civil2pm_session';
export const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 hari
export const DEMO_USERS = Object.freeze({
  PM: {
    id: '00000000-0000-4000-8000-000000000001',
    email: 'demo.pm@civil2pm.app',
  },
  SUPERVISOR: {
    id: '00000000-0000-4000-8000-000000000002',
    email: 'pengawas@civil2pm.app',
  },
  OWNER: {
    id: '00000000-0000-4000-8000-000000000003',
    email: 'owner@civil2pm.app',
  },
  CONTRACTOR: {
    id: '00000000-0000-4000-8000-000000000004',
    email: 'subkon@civil2pm.app',
  },
  ADMIN: {
    id: '00000000-0000-4000-8000-000000000005',
    email: 'admin@civil2pm.app',
  },
});
export const DEMO_USER_ID = DEMO_USERS.PM.id;
export const DEMO_USER_EMAIL = DEMO_USERS.PM.email;

export function getHomePathForRole(role) {
  switch (role) {
    case 'ADMIN':
      return '/portal/admin';
    case 'SUPERVISOR':
      return '/portal/supervisor';
    case 'OWNER':
      return '/portal/owner';
    case 'CONTRACTOR':
      return '/portal/contractor';
    default:
      return '/';
  }
}

function toPublicUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    full_name: row.full_name,
    email: row.email,
    company_name: row.company_name ?? null,
    role: row.role,
    is_active: row.is_active !== undefined ? Boolean(row.is_active) : true,
    home_path: getHomePathForRole(row.role),
    is_demo_account: Boolean(row.is_demo_account),
    created_at: row.created_at,
  };
}

export function setSessionCookie(res, rawToken) {
  const isSecure = env.NODE_ENV === 'production' || env.IS_VERCEL;
  res.cookie(SESSION_COOKIE_NAME, rawToken, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isSecure,
    path: '/',
    maxAge: SESSION_TTL_SECONDS * 1000,
  });
}

export function clearSessionCookie(res) {
  const isSecure = env.NODE_ENV === 'production' || env.IS_VERCEL;
  res.clearCookie(SESSION_COOKIE_NAME, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isSecure,
    path: '/',
  });
}

async function createSessionForUser(clientOrNull, userId, { userAgent = null, ipAddress = null } = {}) {
  const exec = clientOrNull?.query ? clientOrNull : { query };
  const rawToken = generateSessionToken();
  const tokenHash = hashSessionToken(rawToken);
  const safeUa = userAgent ? String(userAgent).slice(0, 255) : null;
  const safeIp = ipAddress ? String(ipAddress).slice(0, 64) : null;

  await exec.query(
    `INSERT INTO user_sessions (user_id, token_hash, user_agent, ip_address, expires_at)
     VALUES ($1, $2, $3, $4, NOW() + ($5 || ' seconds')::INTERVAL)`,
    [userId, tokenHash, safeUa, safeIp, String(SESSION_TTL_SECONDS)]
  );

  // Bersihkan sesi kadaluarsa milik user ini secara ringan
  await exec
    .query('DELETE FROM user_sessions WHERE user_id = $1 AND expires_at <= NOW()', [userId])
    .catch(() => {});

  return rawToken;
}

export async function registerUser({
  full_name,
  email,
  password,
  company_name = null,
  role = 'PM',
  userAgent = null,
  ipAddress = null,
}) {
  const normalizedEmail = email.trim().toLowerCase();
  const allowedRegisterRoles = new Set(['PM', 'SUPERVISOR', 'OWNER', 'CONTRACTOR']);
  const safeRole = allowedRegisterRoles.has(role) ? role : 'PM';
  const passwordHash = await hashPassword(password);

  return withTransaction(async (client) => {
    const existing = await client.query('SELECT id FROM users WHERE email = $1', [normalizedEmail]);
    if (existing.rowCount > 0) {
      throw new AppError(
        409,
        'EMAIL_ALREADY_REGISTERED',
        'Alamat email ini sudah terdaftar. Silakan masuk menggunakan akun Anda.'
      );
    }

    const insertRes = await client.query(
      `INSERT INTO users (full_name, email, password_hash, company_name, role, is_active, is_demo_account)
       VALUES ($1, $2, $3, $4, $5, TRUE, FALSE)
       RETURNING id, full_name, email, company_name, role, is_active, is_demo_account, created_at`,
      [full_name.trim(), normalizedEmail, passwordHash, company_name?.trim() || null, safeRole]
    );

    const user = toPublicUser(insertRes.rows[0]);
    const sessionToken = await createSessionForUser(client, user.id, { userAgent, ipAddress });

    return { user, sessionToken };
  });
}

export async function loginUser({ email, password, userAgent = null, ipAddress = null }) {
  const normalizedEmail = email.trim().toLowerCase();
  const res = await query(
    `SELECT id, full_name, email, password_hash, company_name, role, is_active, is_demo_account, created_at
     FROM users
     WHERE email = $1`,
    [normalizedEmail]
  );

  if (res.rowCount === 0) {
    // Jalankan dummy verify untuk mengurangi perbedaan timing
    await verifyPassword(password, 'scrypt$00000000000000000000000000000000$' + '0'.repeat(128));
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Email atau kata sandi tidak valid.');
  }

  const row = res.rows[0];
  const valid = await verifyPassword(password, row.password_hash);
  if (!valid) {
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Email atau kata sandi tidak valid.');
  }

  if (!row.is_active) {
    throw new AppError(
      403,
      'ACCOUNT_DISABLED',
      'Akun Anda sedang dinonaktifkan oleh Administrator. Hubungi admin sistem untuk mengaktifkan kembali.'
    );
  }

  const sessionToken = await createSessionForUser(null, row.id, { userAgent, ipAddress });
  return { user: toPublicUser(row), sessionToken };
}

export async function loginDemoAccount({ role = 'PM', userAgent = null, ipAddress = null } = {}) {
  if (!env.DEMO_MODE) {
    throw new AppError(
      403,
      'DEMO_MODE_DISABLED',
      'Login akun demo hanya tersedia ketika DEMO_MODE=true.'
    );
  }

  const normalizedRole = String(role || 'PM').toUpperCase();
  const targetDemo = DEMO_USERS[normalizedRole];
  if (!targetDemo) {
    throw new AppError(
      400,
      'INVALID_DEMO_ROLE',
      'Role akun demo tidak valid. Pilih: PM, SUPERVISOR, OWNER, CONTRACTOR, atau ADMIN.'
    );
  }

  const res = await query(
    `SELECT id, full_name, email, company_name, role, is_active, is_demo_account, created_at
     FROM users
     WHERE id = $1`,
    [targetDemo.id]
  );

  if (res.rowCount === 0) {
    throw new AppError(
      503,
      'DEMO_ACCOUNT_MISSING',
      'Akun demo belum tersedia di database. Jalankan npm run db:setup terlebih dahulu.'
    );
  }

  if (!res.rows[0].is_active) {
    throw new AppError(
      403,
      'ACCOUNT_DISABLED',
      'Akun demo ini sedang dinonaktifkan oleh Administrator.'
    );
  }

  const user = toPublicUser(res.rows[0]);
  const sessionToken = await createSessionForUser(null, user.id, { userAgent, ipAddress });
  return { user, sessionToken };
}

export async function getSessionUser(rawToken) {
  if (!rawToken || typeof rawToken !== 'string') return null;
  const tokenHash = hashSessionToken(rawToken);
  const res = await query(
    `SELECT
       u.id, u.full_name, u.email, u.company_name, u.role, u.is_active, u.is_demo_account, u.created_at
     FROM user_sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1
       AND s.expires_at > NOW()
       AND u.is_active = TRUE`,
    [tokenHash]
  );
  if (res.rowCount === 0) return null;
  return toPublicUser(res.rows[0]);
}

export async function logoutSession(rawToken) {
  if (!rawToken || typeof rawToken !== 'string') return;
  const tokenHash = hashSessionToken(rawToken);
  await query('DELETE FROM user_sessions WHERE token_hash = $1', [tokenHash]);
}
