import pg from 'pg';
import { env } from './env.js';

const { Pool, types } = pg;

// Kembalikan tipe PostgreSQL DATE (OID 1082) sebagai string murni 'YYYY-MM-DD'
// untuk mencegah bug pergeseran ±1 hari di zona waktu lokal (mis. WIB/UTC+7).
types.setTypeParser(1082, (value) => value);

const POOL_CACHE_KEY = '__civil2pmPool';

function buildPoolConfig() {
  if (!env.DATABASE_URL) {
    throw new Error('DATABASE_URL belum dikonfigurasi.');
  }

  const parsed = new URL(env.DATABASE_URL);
  const sslMode = parsed.searchParams.get('sslmode');
  const isLocalHost = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';

  // Hapus sslmode dari query string agar tidak bentrok dengan konfigurasi SSL custom pg
  parsed.searchParams.delete('sslmode');

  const useSsl =
    sslMode === 'disable' || env.DB_SSL === 'false'
      ? false
      : !isLocalHost || sslMode === 'require' || env.DB_SSL === 'true';

  return {
    connectionString: parsed.toString(),
    ssl: useSsl ? { rejectUnauthorized: false } : false,
    max: env.DB_POOL_MAX,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000,
    allowExitOnIdle: env.IS_VERCEL,
  };
}

export function getPool() {
  if (!globalThis[POOL_CACHE_KEY]) {
    const pool = new Pool(buildPoolConfig());
    pool.on('error', (err) => {
      console.error('[db] Unexpected idle PostgreSQL client error:', err.message);
    });
    globalThis[POOL_CACHE_KEY] = pool;
  }
  return globalThis[POOL_CACHE_KEY];
}

export async function query(text, params = []) {
  return getPool().query(text, params);
}

export async function withTransaction(callback) {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const result = await callback(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export async function checkDbHealth() {
  const start = Date.now();
  await query('SELECT 1 AS ok');
  return { latencyMs: Date.now() - start };
}

export async function closePool() {
  const pool = globalThis[POOL_CACHE_KEY];
  if (pool) {
    globalThis[POOL_CACHE_KEY] = undefined;
    await pool.end();
  }
}
