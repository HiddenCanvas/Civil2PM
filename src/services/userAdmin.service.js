import { query, withTransaction } from '../config/db.js';
import { AppError } from '../utils/apiResponse.js';
import { hashPassword } from '../utils/password.js';

const ALL_ROLES = new Set(['PM', 'SUPERVISOR', 'OWNER', 'CONTRACTOR', 'ADMIN']);

function toAdminUserRow(row) {
  return {
    id: row.id,
    full_name: row.full_name,
    email: row.email,
    company_name: row.company_name ?? null,
    role: row.role,
    is_active: Boolean(row.is_active),
    is_demo_account: Boolean(row.is_demo_account),
    created_at: row.created_at,
    updated_at: row.updated_at,
    owned_projects_count: Number(row.owned_projects_count ?? 0),
    member_projects_count: Number(row.member_projects_count ?? 0),
    active_sessions_count: Number(row.active_sessions_count ?? 0),
  };
}

export async function listUsers({ search = '', role = 'ALL', status = 'ALL' } = {}) {
  const conditions = [];
  const params = [];

  if (search && search.trim()) {
    params.push(`%${search.trim().toLowerCase()}%`);
    conditions.push(
      `(LOWER(u.full_name) LIKE $${params.length} OR LOWER(u.email) LIKE $${params.length} OR LOWER(COALESCE(u.company_name, '')) LIKE $${params.length})`
    );
  }

  if (role && role !== 'ALL' && ALL_ROLES.has(role)) {
    params.push(role);
    conditions.push(`u.role = $${params.length}`);
  }

  if (status === 'ACTIVE') {
    conditions.push('u.is_active = TRUE');
  } else if (status === 'INACTIVE') {
    conditions.push('u.is_active = FALSE');
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const [listRes, statsRes] = await Promise.all([
    query(
      `SELECT
         u.id,
         u.full_name,
         u.email,
         u.company_name,
         u.role,
         u.is_active,
         u.is_demo_account,
         u.created_at,
         u.updated_at,
         COALESCE(op.cnt, 0)::INT AS owned_projects_count,
         COALESCE(mp.cnt, 0)::INT AS member_projects_count,
         COALESCE(us.cnt, 0)::INT AS active_sessions_count
       FROM users u
       LEFT JOIN (
         SELECT owner_user_id, COUNT(*) AS cnt
         FROM projects
         GROUP BY owner_user_id
       ) op ON op.owner_user_id = u.id
       LEFT JOIN (
         SELECT user_id, COUNT(*) AS cnt
         FROM project_members
         GROUP BY user_id
       ) mp ON mp.user_id = u.id
       LEFT JOIN (
         SELECT user_id, COUNT(*) AS cnt
         FROM user_sessions
         WHERE expires_at > NOW()
         GROUP BY user_id
       ) us ON us.user_id = u.id
       ${whereClause}
       ORDER BY
         CASE u.role
           WHEN 'ADMIN' THEN 1
           WHEN 'PM' THEN 2
           WHEN 'SUPERVISOR' THEN 3
           WHEN 'OWNER' THEN 4
           WHEN 'CONTRACTOR' THEN 5
           ELSE 6
         END ASC,
         u.created_at ASC
       LIMIT 200`,
      params
    ),
    query(
      `SELECT
         COUNT(*)::INT AS total_users,
         COUNT(*) FILTER (WHERE is_active = TRUE)::INT AS active_users,
         COUNT(*) FILTER (WHERE is_active = FALSE)::INT AS inactive_users,
         COUNT(*) FILTER (WHERE role = 'ADMIN')::INT AS admin_count,
         COUNT(*) FILTER (WHERE role = 'PM')::INT AS pm_count,
         COUNT(*) FILTER (WHERE role = 'SUPERVISOR')::INT AS supervisor_count,
         COUNT(*) FILTER (WHERE role = 'OWNER')::INT AS owner_count,
         COUNT(*) FILTER (WHERE role = 'CONTRACTOR')::INT AS contractor_count
       FROM users`
    ),
  ]);

  return {
    items: listRes.rows.map(toAdminUserRow),
    summary: statsRes.rows[0] || {
      total_users: 0,
      active_users: 0,
      inactive_users: 0,
      admin_count: 0,
      pm_count: 0,
      supervisor_count: 0,
      owner_count: 0,
      contractor_count: 0,
    },
  };
}

export async function createUserByAdmin({
  full_name,
  email,
  password,
  company_name = null,
  role = 'PM',
  is_active = true,
}) {
  const normalizedEmail = email.trim().toLowerCase();
  const passwordHash = await hashPassword(password);

  return withTransaction(async (client) => {
    const existing = await client.query('SELECT id FROM users WHERE email = $1', [normalizedEmail]);
    if (existing.rowCount > 0) {
      throw new AppError(
        409,
        'EMAIL_ALREADY_REGISTERED',
        `Alamat email ${normalizedEmail} sudah digunakan akun lain.`
      );
    }

    const insertRes = await client.query(
      `INSERT INTO users (full_name, email, password_hash, company_name, role, is_active, is_demo_account)
       VALUES ($1, $2, $3, $4, $5, $6, FALSE)
       RETURNING id, full_name, email, company_name, role, is_active, is_demo_account, created_at, updated_at`,
      [
        full_name.trim(),
        normalizedEmail,
        passwordHash,
        company_name?.trim() || null,
        role,
        Boolean(is_active),
      ]
    );

    return toAdminUserRow(insertRes.rows[0]);
  });
}

export async function updateUserByAdmin(
  actorUserId,
  targetUserId,
  { full_name, email, company_name, role, is_active, new_password }
) {
  return withTransaction(async (client) => {
    const curRes = await client.query(
      `SELECT id, full_name, email, company_name, role, is_active, is_demo_account, created_at, updated_at
       FROM users
       WHERE id = $1
       FOR UPDATE`,
      [targetUserId]
    );

    if (curRes.rowCount === 0) {
      throw new AppError(404, 'USER_NOT_FOUND', 'Akun pengguna tidak ditemukan.');
    }

    const current = curRes.rows[0];
    const nextRole = role !== undefined ? role : current.role;
    const nextActive = is_active !== undefined ? Boolean(is_active) : Boolean(current.is_active);

    // Perlindungan self-lockout: admin tidak boleh menonaktifkan atau mencabut role ADMIN dirinya sendiri
    if (actorUserId === targetUserId) {
      if (nextRole !== 'ADMIN') {
        throw new AppError(
          400,
          'CANNOT_MODIFY_OWN_ADMIN_STATUS',
          'Anda tidak dapat menurunkan peran ADMIN dari akun yang sedang digunakan.'
        );
      }
      if (!nextActive) {
        throw new AppError(
          400,
          'CANNOT_MODIFY_OWN_ADMIN_STATUS',
          'Anda tidak dapat menonaktifkan akun yang sedang digunakan.'
        );
      }
    }

    // Perlindungan last-admin: minimal 1 ADMIN aktif harus selalu tersisa di sistem
    const wasActiveAdmin = current.role === 'ADMIN' && Boolean(current.is_active);
    const willBeActiveAdmin = nextRole === 'ADMIN' && nextActive;
    if (wasActiveAdmin && !willBeActiveAdmin) {
      const adminCountRes = await client.query(
        `SELECT COUNT(*)::INT AS cnt
         FROM users
         WHERE role = 'ADMIN' AND is_active = TRUE AND id <> $1`,
        [targetUserId]
      );
      if ((adminCountRes.rows[0]?.cnt ?? 0) === 0) {
        throw new AppError(
          400,
          'LAST_ADMIN_REQUIRED',
          'Minimal harus tersisa satu akun ADMIN yang aktif di sistem.'
        );
      }
    }

    const setClauses = [];
    const params = [];

    if (full_name !== undefined) {
      params.push(full_name.trim());
      setClauses.push(`full_name = $${params.length}`);
    }

    if (email !== undefined) {
      const normalizedEmail = email.trim().toLowerCase();
      if (normalizedEmail !== current.email) {
        const dup = await client.query(
          'SELECT id FROM users WHERE email = $1 AND id <> $2',
          [normalizedEmail, targetUserId]
        );
        if (dup.rowCount > 0) {
          throw new AppError(
            409,
            'EMAIL_ALREADY_REGISTERED',
            `Alamat email ${normalizedEmail} sudah digunakan akun lain.`
          );
        }
        params.push(normalizedEmail);
        setClauses.push(`email = $${params.length}`);
      }
    }

    if (company_name !== undefined) {
      params.push(company_name ? company_name.trim() : null);
      setClauses.push(`company_name = $${params.length}`);
    }

    if (role !== undefined && role !== current.role) {
      params.push(role);
      setClauses.push(`role = $${params.length}`);
    }

    if (is_active !== undefined && Boolean(is_active) !== Boolean(current.is_active)) {
      params.push(Boolean(is_active));
      setClauses.push(`is_active = $${params.length}`);
    }

    let passwordUpdated = false;
    if (new_password !== undefined && new_password !== '') {
      const newHash = await hashPassword(new_password);
      params.push(newHash);
      setClauses.push(`password_hash = $${params.length}`);
      passwordUpdated = true;
    }

    let updatedRow = current;
    if (setClauses.length > 0) {
      params.push(targetUserId);
      const updRes = await client.query(
        `UPDATE users
         SET ${setClauses.join(', ')}
         WHERE id = $${params.length}
         RETURNING id, full_name, email, company_name, role, is_active, is_demo_account, created_at, updated_at`,
        params
      );
      updatedRow = updRes.rows[0];
    }

    // Jika role global berubah antar peran anggota proyek, sinkronkan keanggotaan non-owner agar portal langsung konsisten
    if (role !== undefined && role !== current.role) {
      if (role === 'SUPERVISOR' || role === 'OWNER' || role === 'CONTRACTOR') {
        await client.query(
          `UPDATE project_members pm
           SET member_role = $1::varchar,
               stakeholder_id = CASE WHEN $1::varchar = 'OWNER' THEN NULL ELSE pm.stakeholder_id END
           FROM projects p
           WHERE pm.project_id = p.id
             AND pm.user_id = $2
             AND p.owner_user_id <> $2`,
          [role, targetUserId]
        );
      }
    }

    // Jika akun dinonaktifkan atau password direset (untuk user lain), cabut semua sesi aktifnya segera
    let revokedSessions = 0;
    if (!nextActive || (passwordUpdated && actorUserId !== targetUserId)) {
      const rev = await client.query('DELETE FROM user_sessions WHERE user_id = $1', [targetUserId]);
      revokedSessions = rev.rowCount;
    }

    return {
      user: toAdminUserRow(updatedRow),
      revoked_sessions: revokedSessions,
    };
  });
}

export async function deleteUserByAdmin(actorUserId, targetUserId) {
  return withTransaction(async (client) => {
    if (actorUserId === targetUserId) {
      throw new AppError(
        400,
        'CANNOT_DELETE_SELF',
        'Anda tidak dapat menghapus akun yang sedang digunakan.'
      );
    }

    const curRes = await client.query(
      'SELECT id, full_name, email, role, is_active FROM users WHERE id = $1 FOR UPDATE',
      [targetUserId]
    );
    if (curRes.rowCount === 0) {
      throw new AppError(404, 'USER_NOT_FOUND', 'Akun pengguna tidak ditemukan.');
    }

    const target = curRes.rows[0];
    if (target.role === 'ADMIN' && Boolean(target.is_active)) {
      const adminCountRes = await client.query(
        `SELECT COUNT(*)::INT AS cnt
         FROM users
         WHERE role = 'ADMIN' AND is_active = TRUE AND id <> $1`,
        [targetUserId]
      );
      if ((adminCountRes.rows[0]?.cnt ?? 0) === 0) {
        throw new AppError(
          400,
          'LAST_ADMIN_REQUIRED',
          'Minimal harus tersisa satu akun ADMIN yang aktif di sistem.'
        );
      }
    }

    await client.query('DELETE FROM users WHERE id = $1', [targetUserId]);

    return {
      deleted: true,
      id: target.id,
      email: target.email,
      full_name: target.full_name,
    };
  });
}

export async function listAllProjectsOverview() {
  const { rows } = await query(
    `SELECT
       p.id,
       p.name,
       p.unit_spec,
       pt.label AS project_type_label,
       p.start_date,
       p.target_end_date,
       p.is_demo_seed,
       p.created_at,
       u.full_name AS owner_name,
       u.email AS owner_email,
       COALESCE(ts.total_tasks, 0)::INT AS total_tasks,
       COALESCE(ts.completed_count, 0)::INT AS completed_count,
       COALESCE(ts.delayed_count, 0)::INT AS delayed_count,
       COALESCE(ts.overall_progress_pct, 0)::NUMERIC(5,2) AS overall_progress_pct,
       ts.planned_end_date,
       COALESCE(pa.pending_approval_count, 0)::INT AS pending_approval_count,
       COALESCE(pm.member_count, 0)::INT AS member_count
     FROM projects p
     JOIN project_types pt ON pt.code = p.project_type_code
     JOIN users u ON u.id = p.owner_user_id
     LEFT JOIN (
       SELECT
         project_id,
         COUNT(*) AS total_tasks,
         COUNT(*) FILTER (WHERE status = 'COMPLETED') AS completed_count,
         COUNT(*) FILTER (WHERE status = 'DELAYED') AS delayed_count,
         ROUND(COALESCE(AVG(progress_pct), 0), 2) AS overall_progress_pct,
         MAX(end_date) AS planned_end_date
       FROM v_tasks_schedule
       GROUP BY project_id
     ) ts ON ts.project_id = p.id
     LEFT JOIN (
       SELECT ar.project_id, COUNT(*) AS pending_approval_count
       FROM pending_approvals papp
       JOIN agent_runs ar ON ar.id = papp.run_id
       WHERE papp.status = 'PENDING'
       GROUP BY ar.project_id
     ) pa ON pa.project_id = p.id
     LEFT JOIN (
       SELECT project_id, COUNT(*) AS member_count
       FROM project_members
       GROUP BY project_id
     ) pm ON pm.project_id = p.id
     ORDER BY p.is_demo_seed DESC, p.created_at DESC
     LIMIT 100`
  );

  return rows.map((r) => ({
    ...r,
    overall_progress_pct: Number(r.overall_progress_pct),
  }));
}
