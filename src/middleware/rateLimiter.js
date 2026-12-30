import rateLimit from 'express-rate-limit';
import { query } from '../config/db.js';
import { env } from '../config/env.js';
import { sendError } from '../utils/apiResponse.js';

function createLimitHandler(message) {
  return (_req, res) =>
    sendError(res, {
      statusCode: 429,
      code: 'RATE_LIMITED',
      message,
    });
}

function getClientIp(req) {
  return String(req.ip || req.socket?.remoteAddress || 'unknown').slice(0, 64);
}

/**
 * Rate limiter berbasis PostgreSQL (tabel rate_limits) agar akurat di belakang
 * banyak instance Vercel Serverless. Pada NODE_ENV=test, otomatis fallback ke in-memory.
 */
function createDbRateLimiter({ prefix, windowMs, limit, keyFn, message }) {
  const memoryFallback = rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: createLimitHandler(message),
  });

  return async (req, res, next) => {
    if (env.NODE_ENV === 'test') {
      return memoryFallback(req, res, next);
    }

    const identity = keyFn ? keyFn(req) : getClientIp(req);
    const bucketKey = `${prefix}:${String(identity).slice(0, 120)}`;

    try {
      const result = await query(
        `INSERT INTO rate_limits (bucket_key, hit_count, window_expires_at)
         VALUES ($1, 1, NOW() + ($2 || ' milliseconds')::INTERVAL)
         ON CONFLICT (bucket_key) DO UPDATE SET
           hit_count = CASE
             WHEN rate_limits.window_expires_at <= NOW() THEN 1
             ELSE rate_limits.hit_count + 1
           END,
           window_expires_at = CASE
             WHEN rate_limits.window_expires_at <= NOW() THEN NOW() + ($2 || ' milliseconds')::INTERVAL
             ELSE rate_limits.window_expires_at
           END
         RETURNING hit_count, GREATEST(1, EXTRACT(EPOCH FROM (window_expires_at - NOW()))::INT) AS retry_after_sec`,
        [bucketKey, String(windowMs)]
      );

      const row = result.rows[0];
      const remaining = Math.max(0, limit - Number(row.hit_count));

      // Pembersihan ringan baris rate_limits kedaluwarsa (~5% request, non-blocking)
      if (Math.random() < 0.05) {
        query('DELETE FROM rate_limits WHERE window_expires_at <= NOW()').catch(() => {});
      }

      res.setHeader('RateLimit-Limit', String(limit));
      res.setHeader('RateLimit-Remaining', String(remaining));

      if (Number(row.hit_count) > limit) {
        res.setHeader('Retry-After', String(row.retry_after_sec));
        return sendError(res, {
          statusCode: 429,
          code: 'RATE_LIMITED',
          message,
        });
      }

      return next();
    } catch {
      // Fail-open ke limiter memori jika query rate_limits sementara gagal
      return memoryFallback(req, res, next);
    }
  };
}

export const apiRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 120,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  handler: createLimitHandler('Terlalu banyak permintaan API. Coba lagi dalam 1 menit.'),
});

export const authRateLimiter = createDbRateLimiter({
  prefix: 'auth',
  windowMs: 15 * 60 * 1000,
  limit: 25,
  keyFn: (req) => getClientIp(req),
  message: 'Terlalu banyak percobaan autentikasi. Tunggu 15 menit lalu coba lagi.',
});

export const demoAuthRateLimiter = createDbRateLimiter({
  prefix: 'demo-auth',
  windowMs: 15 * 60 * 1000,
  limit: 60,
  keyFn: (req) => getClientIp(req),
  message: 'Batas pergantian akun demo sementara tercapai. Tunggu beberapa menit lalu coba lagi.',
});

export const agentRateLimiter = createDbRateLimiter({
  prefix: 'agent',
  windowMs: 60 * 1000,
  limit: 15,
  keyFn: (req) => req.user?.id || getClientIp(req),
  message:
    'Batas pemanggilan AI Agent tercapai (maks. 15 permintaan/menit per akun). Tunggu sebentar lalu coba lagi.',
});
