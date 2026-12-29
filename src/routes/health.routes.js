import { Router } from 'express';
import { checkDbHealth } from '../config/db.js';
import { env } from '../config/env.js';
import { sendError, sendSuccess } from '../utils/apiResponse.js';

const router = Router();

router.get('/health', async (_req, res) => {
  const mem = process.memoryUsage();
  const memory = {
    rss_mb: Number((mem.rss / 1024 / 1024).toFixed(2)),
    heap_used_mb: Number((mem.heapUsed / 1024 / 1024).toFixed(2)),
  };

  try {
    const db = await checkDbHealth();
    return sendSuccess(res, {
      status: 'ok',
      service: 'civil2pm-agent',
      runtime: env.IS_VERCEL ? 'vercel-serverless' : 'node-server',
      environment: env.NODE_ENV,
      demo_mode: env.DEMO_MODE,
      database: {
        status: 'connected',
        latency_ms: db.latencyMs,
      },
      uptime_seconds: Math.floor(process.uptime()),
      memory,
    });
  } catch (error) {
    return sendError(res, {
      statusCode: 503,
      code: 'DB_UNAVAILABLE',
      message: 'Koneksi database PostgreSQL tidak tersedia saat ini.',
    });
  }
});

export default router;
