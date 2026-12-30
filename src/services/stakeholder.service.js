import { query, withTransaction } from '../config/db.js';
import { AppError } from '../utils/apiResponse.js';

export async function listProjectStakeholders(projectId, userId) {
  const projCheck = await query(
    'SELECT id FROM projects WHERE id = $1 AND owner_user_id = $2',
    [projectId, userId]
  );
  if (projCheck.rowCount === 0) {
    throw new AppError(404, 'PROJECT_NOT_FOUND', 'Proyek tidak ditemukan.');
  }

  const { rows } = await query(
    `SELECT
       s.id,
       s.name,
       s.category,
       s.email,
       s.telegram_chat_id,
       s.created_at,
       ps.role_title,
       ps.is_active
     FROM project_stakeholders ps
     JOIN stakeholders s ON s.id = ps.stakeholder_id
     WHERE ps.project_id = $1
     ORDER BY s.category ASC, s.name ASC`,
    [projectId]
  );

  return rows;
}

export async function createProjectStakeholder(projectId, userId, payload) {
  return withTransaction(async (client) => {
    const projCheck = await client.query(
      'SELECT id FROM projects WHERE id = $1 AND owner_user_id = $2',
      [projectId, userId]
    );
    if (projCheck.rowCount === 0) {
      throw new AppError(404, 'PROJECT_NOT_FOUND', 'Proyek tidak ditemukan.');
    }

    const email = payload.email?.trim() || null;
    const telegramChatId = payload.telegram_chat_id?.trim() || null;
    if (payload.category === 'EXTERNAL' && !email) {
      throw new AppError(
        400,
        'EMAIL_REQUIRED_FOR_EXTERNAL',
        'Stakeholder EXTERNAL wajib memiliki alamat email agar pemberitahuan jadwal resmi dapat dikirim.'
      );
    }
    if (!email && !telegramChatId) {
      throw new AppError(
        400,
        'CONTACT_REQUIRED',
        'Stakeholder wajib memiliki minimal satu kontak (email atau telegram_chat_id).'
      );
    }

    const stRes = await client.query(
      `INSERT INTO stakeholders (name, category, email, telegram_chat_id)
       VALUES ($1, $2, $3, $4)
       RETURNING id, name, category, email, telegram_chat_id, created_at`,
      [payload.name, payload.category, email, telegramChatId]
    );

    const stakeholder = stRes.rows[0];
    const relRes = await client.query(
      `INSERT INTO project_stakeholders (project_id, stakeholder_id, role_title, is_active)
       VALUES ($1, $2, $3, $4)
       RETURNING role_title, is_active`,
      [projectId, stakeholder.id, payload.role_title, payload.is_active ?? true]
    );

    return {
      ...stakeholder,
      role_title: relRes.rows[0].role_title,
      is_active: relRes.rows[0].is_active,
    };
  });
}

export async function updateProjectStakeholder(projectId, userId, stakeholderId, payload) {
  return withTransaction(async (client) => {
    const projCheck = await client.query(
      'SELECT id FROM projects WHERE id = $1 AND owner_user_id = $2',
      [projectId, userId]
    );
    if (projCheck.rowCount === 0) {
      throw new AppError(404, 'PROJECT_NOT_FOUND', 'Proyek tidak ditemukan.');
    }

    const existingRes = await client.query(
      `SELECT
         s.id, s.name, s.category, s.email, s.telegram_chat_id, s.created_at,
         ps.role_title, ps.is_active
       FROM project_stakeholders ps
       JOIN stakeholders s ON s.id = ps.stakeholder_id
       WHERE ps.project_id = $1 AND ps.stakeholder_id = $2
       FOR UPDATE`,
      [projectId, stakeholderId]
    );

    if (existingRes.rowCount === 0) {
      throw new AppError(404, 'STAKEHOLDER_NOT_FOUND', 'Stakeholder tidak ditemukan pada proyek ini.');
    }

    const current = existingRes.rows[0];
    const nextCategory = payload.category ?? current.category;
    const nextEmail =
      payload.email !== undefined ? payload.email?.trim() || null : current.email;
    const nextTelegram =
      payload.telegram_chat_id !== undefined
        ? payload.telegram_chat_id?.trim() || null
        : current.telegram_chat_id;

    if (nextCategory === 'EXTERNAL' && !nextEmail) {
      throw new AppError(
        400,
        'EMAIL_REQUIRED_FOR_EXTERNAL',
        'Stakeholder EXTERNAL wajib memiliki alamat email agar pemberitahuan jadwal resmi dapat dikirim.'
      );
    }

    if (!nextEmail && !nextTelegram) {
      throw new AppError(
        400,
        'CONTACT_REQUIRED',
        'Stakeholder wajib memiliki minimal satu kontak (email atau telegram_chat_id).'
      );
    }

    const stRes = await client.query(
      `UPDATE stakeholders
       SET name = $1, category = $2, email = $3, telegram_chat_id = $4
       WHERE id = $5
       RETURNING id, name, category, email, telegram_chat_id, created_at`,
      [
        payload.name ?? current.name,
        payload.category ?? current.category,
        nextEmail,
        nextTelegram,
        stakeholderId,
      ]
    );

    const relRes = await client.query(
      `UPDATE project_stakeholders
       SET role_title = $1, is_active = $2
       WHERE project_id = $3 AND stakeholder_id = $4
       RETURNING role_title, is_active`,
      [
        payload.role_title ?? current.role_title,
        payload.is_active ?? current.is_active,
        projectId,
        stakeholderId,
      ]
    );

    return {
      ...stRes.rows[0],
      role_title: relRes.rows[0].role_title,
      is_active: relRes.rows[0].is_active,
    };
  });
}

export async function deleteProjectStakeholder(projectId, userId, stakeholderId) {
  return withTransaction(async (client) => {
    const projCheck = await client.query(
      'SELECT id FROM projects WHERE id = $1 AND owner_user_id = $2',
      [projectId, userId]
    );
    if (projCheck.rowCount === 0) {
      throw new AppError(404, 'PROJECT_NOT_FOUND', 'Proyek tidak ditemukan.');
    }

    const delRel = await client.query(
      `DELETE FROM project_stakeholders
       WHERE project_id = $1 AND stakeholder_id = $2
       RETURNING stakeholder_id`,
      [projectId, stakeholderId]
    );

    if (delRel.rowCount === 0) {
      throw new AppError(404, 'STAKEHOLDER_NOT_FOUND', 'Stakeholder tidak ditemukan pada proyek ini.');
    }

    // Hapus master stakeholder hanya jika tidak lagi dipakai proyek lain maupun histori email draft
    const usageCheck = await client.query(
      `SELECT
         (SELECT COUNT(*) FROM project_stakeholders WHERE stakeholder_id = $1)::INT AS project_refs,
         (SELECT COUNT(*) FROM approval_email_drafts WHERE stakeholder_id = $1)::INT AS draft_refs`,
      [stakeholderId]
    );
    const { project_refs: projectRefs, draft_refs: draftRefs } = usageCheck.rows[0];
    if (projectRefs === 0 && draftRefs === 0) {
      await client.query('DELETE FROM stakeholders WHERE id = $1', [stakeholderId]);
    }

    return { id: stakeholderId, removed_from_project: true };
  });
}
