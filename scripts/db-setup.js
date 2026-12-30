import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const { Client } = pg;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function buildClientConfig(rawUrl) {
  const parsed = new URL(rawUrl);
  const sslMode = parsed.searchParams.get('sslmode');
  const isLocal = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';

  // Hapus sslmode dari URI agar pg-connection-string tidak menimpa opsi ssl custom
  parsed.searchParams.delete('sslmode');

  const useSsl =
    sslMode === 'disable'
      ? false
      : process.env.DB_SSL === 'false'
        ? false
        : !isLocal || sslMode === 'require' || process.env.DB_SSL === 'true';

  return {
    connectionString: parsed.toString(),
    ssl: useSsl ? { rejectUnauthorized: false } : false,
    connectionTimeoutMillis: 25000,
  };
}

async function runSqlFile(client, relativePath) {
  const fullPath = path.join(rootDir, relativePath);
  const sql = await fs.readFile(fullPath, 'utf8');
  console.log(`[db-setup] Menjalankan ${relativePath}...`);
  await client.query(sql);
  console.log(`[db-setup] Selesai: ${relativePath}`);
}

async function main() {
  const mode = process.argv[2] || 'all';
  if (!['schema', 'seed', 'all'].includes(mode)) {
    console.error('Penggunaan: node scripts/db-setup.js [schema|seed|all]');
    process.exit(1);
  }

  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error('[db-setup] ERROR: DATABASE_URL belum diset di .env atau environment.');
    process.exit(1);
  }

  const client = new Client(buildClientConfig(databaseUrl));

  try {
    await client.connect();
    if (mode === 'schema' || mode === 'all') {
      await runSqlFile(client, 'sql/001_schema.sql');
      await runSqlFile(client, 'sql/003_auth_and_hardening.sql');
      await runSqlFile(client, 'sql/004_rbac_multi_role.sql');
      await runSqlFile(client, 'sql/005_global_user_management.sql');
      await runSqlFile(client, 'sql/006_contractor_acknowledgments.sql');
    }
    if (mode === 'seed' || mode === 'all') {
      await runSqlFile(client, 'sql/002_seed_demo.sql');
    }

    const summary = await client.query(`
      SELECT
        (SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE')::INT AS table_count,
        (SELECT COUNT(*) FROM information_schema.views WHERE table_schema = 'public' AND table_name IN ('v_tasks_schedule', 'v_incident_impacts'))::INT AS view_count,
        (SELECT COUNT(*) FROM users)::INT AS total_users,
        (SELECT COUNT(*) FROM project_members)::INT AS total_members,
        (SELECT COUNT(*) FROM projects WHERE is_demo_seed = TRUE)::INT AS demo_projects,
        (SELECT COUNT(*) FROM tasks)::INT AS total_tasks
    `);

    console.log('[db-setup] Verifikasi DB:', summary.rows[0]);
  } catch (error) {
    console.error('[db-setup] Gagal mengeksekusi SQL:', error.message);
    process.exitCode = 1;
  } finally {
    await client.end().catch(() => {});
  }
}

main();
