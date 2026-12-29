import app from './app.js';
import { env } from './config/env.js';
import { closePool } from './config/db.js';

const server = app.listen(env.PORT, () => {
  console.log(
    `[civil2pm] Server berjalan di http://localhost:${env.PORT} (env=${env.NODE_ENV}, poolMax=${env.DB_POOL_MAX})`
  );
});

let isShuttingDown = false;

async function shutdown(signal) {
  if (isShuttingDown) return;
  isShuttingDown = true;
  console.log(`[civil2pm] Menerima sinyal ${signal}, memulai graceful shutdown...`);

  const forceExitTimer = setTimeout(() => {
    console.error('[civil2pm] Force exit karena shutdown melebihi 8 detik.');
    process.exit(1);
  }, 8000);
  forceExitTimer.unref();

  server.close(async (closeErr) => {
    if (closeErr) {
      console.error('[civil2pm] Gagal menutup HTTP server:', closeErr.message);
    }
    try {
      await closePool();
      console.log('[civil2pm] Pool PostgreSQL ditutup bersih.');
    } catch (dbErr) {
      console.error('[civil2pm] Gagal menutup pool PostgreSQL:', dbErr.message);
    }
    clearTimeout(forceExitTimer);
    process.exit(closeErr ? 1 : 0);
  });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
