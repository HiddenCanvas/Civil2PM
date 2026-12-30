import { env } from '../config/env.js';
import { sendError } from '../utils/apiResponse.js';
import {
  clearSessionCookie,
  getSessionUser,
  SESSION_COOKIE_NAME,
} from '../services/auth.service.js';

export function parseCookies(cookieHeader) {
  const cookies = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') return cookies;

  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        cookies[key] = decodeURIComponent(val);
      } catch {
        cookies[key] = val;
      }
    }
  }
  return cookies;
}

export function extractSessionToken(req) {
  const cookies = parseCookies(req.headers?.cookie);
  return cookies[SESSION_COOKIE_NAME] || null;
}

export async function requireAuth(req, res, next) {
  try {
    const rawToken = extractSessionToken(req);
    if (!rawToken) {
      return sendError(res, {
        statusCode: 401,
        code: 'UNAUTHORIZED',
        message: 'Sesi tidak ditemukan. Silakan masuk terlebih dahulu.',
      });
    }

    const user = await getSessionUser(rawToken);
    if (!user) {
      clearSessionCookie(res);
      return sendError(res, {
        statusCode: 401,
        code: 'UNAUTHORIZED',
        message: 'Sesi Anda telah berakhir. Silakan masuk kembali.',
      });
    }

    req.user = user;
    req.sessionToken = rawToken;
    return next();
  } catch (err) {
    return next(err);
  }
}

export function requireRoles(...allowedRoles) {
  const allowedSet = new Set(allowedRoles);
  return (req, res, next) => {
    if (!req.user) {
      return sendError(res, {
        statusCode: 401,
        code: 'UNAUTHORIZED',
        message: 'Sesi tidak ditemukan. Silakan masuk terlebih dahulu.',
      });
    }
    if (!allowedSet.has(req.user.role)) {
      return sendError(res, {
        statusCode: 403,
        code: 'FORBIDDEN_ROLE',
        message: `Aksi ini tidak diizinkan untuk peran ${req.user.role}.`,
      });
    }
    return next();
  };
}

/**
 * Perlindungan CSRF untuk request mutasi (POST/PUT/PATCH/DELETE) berbasis cookie session:
 * memverifikasi header Origin/Referer sesuai dengan host aplikasi sendiri.
 */
export function requireSameOrigin(req, res, next) {
  const method = (req.method || 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return next();
  }

  const originHeader = req.headers?.origin || req.headers?.referer;
  if (!originHeader) {
    return next();
  }

  let requestOrigin;
  try {
    requestOrigin = new URL(originHeader).origin;
  } catch {
    return sendError(res, {
      statusCode: 403,
      code: 'CSRF_FORBIDDEN',
      message: 'Header Origin/Referer tidak valid.',
    });
  }

  const allowedOrigins = new Set();
  const host = req.get('host');
  if (host) {
    allowedOrigins.add(`http://${host}`);
    allowedOrigins.add(`https://${host}`);
  }
  try {
    allowedOrigins.add(new URL(env.APP_BASE_URL).origin);
  } catch {}

  if (!allowedOrigins.has(requestOrigin)) {
    return sendError(res, {
      statusCode: 403,
      code: 'CSRF_FORBIDDEN',
      message: 'Permintaan lintas origin ditolak demi keamanan sesi.',
    });
  }

  return next();
}
