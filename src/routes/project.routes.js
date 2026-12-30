import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, requireRoles, requireSameOrigin } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { isValidIsoDate } from '../utils/dateUtc.js';
import * as projectController from '../controllers/project.controller.js';
import * as taskController from '../controllers/task.controller.js';
import * as stakeholderController from '../controllers/stakeholder.controller.js';
import * as approvalController from '../controllers/approval.controller.js';

const router = Router();

const uuidSchema = z.string().uuid('Harus berupa UUID yang valid.');
const isoDateSchema = z
  .string()
  .refine(isValidIsoDate, 'Tanggal harus berformat YYYY-MM-DD yang valid.');

const optionalEmailSchema = z
  .union([z.string().trim().email('Format email tidak valid.').max(160), z.literal(''), z.null()])
  .optional()
  .transform((val) => (val === '' ? null : val));

const optionalTelegramSchema = z
  .union([z.string().trim().min(1).max(64), z.literal(''), z.null()])
  .optional()
  .transform((val) => (val === '' ? null : val));

const projectIdParams = z.object({ id: uuidSchema });
const taskParams = z.object({ id: uuidSchema, taskId: uuidSchema });
const stakeholderParams = z.object({ id: uuidSchema, sid: uuidSchema });
const approvalParams = z.object({ id: uuidSchema, aid: uuidSchema });
const memberParams = z.object({ id: uuidSchema, memberUserId: uuidSchema });

const taskStatusEnum = z.enum(['NOT_STARTED', 'IN_PROGRESS', 'DELAYED', 'COMPLETED']);
const stakeholderCategoryEnum = z.enum(['INTERNAL', 'EXTERNAL']);
const approvalStatusQueryEnum = z.enum([
  'PENDING',
  'EXECUTING',
  'APPROVED',
  'EDITED_APPROVED',
  'REJECTED',
  'FAILED',
  'ALL',
]);

const createProjectBody = z
  .object({
    project_type_code: z.string().trim().min(2).max(30),
    name: z.string().trim().min(2).max(150),
    unit_spec: z.string().trim().min(2).max(120),
    start_date: isoDateSchema,
    target_end_date: isoDateSchema.nullable().optional(),
    daily_operational_cost: z.coerce.number().min(0).max(999999999999.99).default(0),
    special_constraints: z.string().trim().max(2000).nullable().optional(),
    auto_internal_alert: z.boolean().optional().default(true),
    stakeholders: z
      .array(
        z
          .object({
            name: z.string().trim().min(2).max(120),
            category: stakeholderCategoryEnum,
            role_title: z.string().trim().min(2).max(100),
            email: optionalEmailSchema,
            telegram_chat_id: optionalTelegramSchema,
          })
          .refine((s) => Boolean(s.email || s.telegram_chat_id), {
            message: 'Setiap stakeholder wajib memiliki email atau telegram_chat_id.',
          })
          .refine((s) => s.category !== 'EXTERNAL' || Boolean(s.email), {
            message: 'Stakeholder EXTERNAL wajib memiliki alamat email.',
            path: ['email'],
          })
      )
      .max(20)
      .optional(),
  })
  .refine((data) => !data.target_end_date || data.target_end_date >= data.start_date, {
    message: 'target_end_date tidak boleh sebelum start_date.',
    path: ['target_end_date'],
  });

const patchProjectBody = z
  .object({
    name: z.string().trim().min(2).max(150).optional(),
    unit_spec: z.string().trim().min(2).max(120).optional(),
    start_date: isoDateSchema.optional(),
    target_end_date: isoDateSchema.nullable().optional(),
    daily_operational_cost: z.coerce.number().min(0).max(999999999999.99).optional(),
    special_constraints: z.string().trim().max(2000).nullable().optional(),
    auto_internal_alert: z.boolean().optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'Minimal satu field harus diisi untuk memperbarui proyek.',
  });

const createTaskBody = z.object({
  title: z.string().trim().min(2).max(150),
  phase_order: z.coerce.number().int().min(1).max(1000).optional(),
  stakeholder_id: uuidSchema.nullable().optional(),
  start_date: isoDateSchema,
  duration_days: z.coerce.number().int().min(1).max(3650),
  progress_pct: z.coerce.number().int().min(0).max(100).optional(),
  status: taskStatusEnum.optional(),
  depends_on_ids: z.array(uuidSchema).max(50).optional(),
});

const updateTaskBody = z.object({
  version: z.coerce.number().int().min(1),
  title: z.string().trim().min(2).max(150).optional(),
  phase_order: z.coerce.number().int().min(1).max(1000).optional(),
  stakeholder_id: uuidSchema.nullable().optional(),
  start_date: isoDateSchema.optional(),
  duration_days: z.coerce.number().int().min(1).max(3650).optional(),
  progress_pct: z.coerce.number().int().min(0).max(100).optional(),
  status: taskStatusEnum.optional(),
  depends_on_ids: z.array(uuidSchema).max(50).optional(),
  auto_cascade: z.boolean().optional().default(false),
});

const replaceDependenciesBody = z.object({
  depends_on_ids: z.array(uuidSchema).max(50),
});

const updateTaskProgressBody = z
  .object({
    version: z.coerce.number().int().min(1),
    progress_pct: z.coerce.number().int().min(0).max(100).optional(),
    status: taskStatusEnum.optional(),
  })
  .refine((d) => d.progress_pct !== undefined || d.status !== undefined, {
    message: 'Minimal progress_pct atau status wajib diisi.',
  });

const upsertMemberBody = z.object({
  email: z.string().trim().email('Format email tidak valid.').max(160),
  member_role: z.enum(['SUPERVISOR', 'OWNER', 'CONTRACTOR']),
  stakeholder_id: uuidSchema.nullable().optional(),
});

const createStakeholderBody = z
  .object({
    name: z.string().trim().min(2).max(120),
    category: stakeholderCategoryEnum,
    role_title: z.string().trim().min(2).max(100),
    email: optionalEmailSchema,
    telegram_chat_id: optionalTelegramSchema,
    is_active: z.boolean().optional().default(true),
  })
  .refine((data) => Boolean(data.email || data.telegram_chat_id), {
    message: 'Minimal email atau telegram_chat_id wajib diisi.',
  })
  .refine((data) => data.category !== 'EXTERNAL' || Boolean(data.email), {
    message: 'Stakeholder EXTERNAL wajib memiliki alamat email.',
    path: ['email'],
  });

const updateStakeholderBody = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    category: stakeholderCategoryEnum.optional(),
    role_title: z.string().trim().min(2).max(100).optional(),
    email: optionalEmailSchema,
    telegram_chat_id: optionalTelegramSchema,
    is_active: z.boolean().optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'Minimal satu field harus diisi untuk memperbarui stakeholder.',
  });

const approvalsQuery = z.object({
  status: approvalStatusQueryEnum.optional().default('PENDING'),
});

const agentLogsQuery = z.object({
  cursor: z.string().trim().min(1).max(300).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional().default(30),
});

const approvalDecisionBody = z.object({
  decision: z.enum(['APPROVE', 'EDIT_APPROVE', 'REJECT']),
  decision_note: z.string().trim().max(500).nullable().optional(),
  edited_delay_days: z.coerce.number().int().min(0).max(180).optional(),
  edited_items: z
    .array(
      z.object({
        task_id: uuidSchema,
        final_start_date: isoDateSchema,
        final_duration_days: z.coerce.number().int().min(1).max(3650),
      })
    )
    .max(50)
    .optional(),
  edited_subject: z.string().trim().min(3).max(140).optional(),
  edited_body: z.string().trim().min(10).max(4000).optional(),
});

const contractorAckBody = z.object({
  response_status: z.enum(['CONFIRMED', 'NEEDS_DISCUSSION']),
  response_note: z.string().trim().max(500).nullable().optional(),
});

// Project types lookup (publik / referensi)
router.get('/project-types', projectController.listProjectTypes);

// Seluruh endpoint /api/projects* wajib autentikasi + same-origin CSRF check
router.use('/projects', requireSameOrigin, requireAuth);

const requirePm = requireRoles('PM', 'ADMIN');
const requireFieldTeam = requireRoles('PM', 'SUPERVISOR', 'ADMIN');

// Projects (list & workspace tersedia sesuai hak peran masing-masing; mutasi khusus PM)
router.get('/projects', projectController.listProjects);
router.post(
  '/projects',
  requirePm,
  validate({ body: createProjectBody }),
  projectController.createProject
);
router.get(
  '/projects/:id/workspace',
  validate({ params: projectIdParams }),
  projectController.getProjectWorkspace
);
router.patch(
  '/projects/:id',
  requirePm,
  validate({ params: projectIdParams, body: patchProjectBody }),
  projectController.updateProject
);
router.delete(
  '/projects/:id',
  requirePm,
  validate({ params: projectIdParams }),
  projectController.deleteProject
);
router.post(
  '/projects/:id/share-token/rotate',
  requirePm,
  validate({ params: projectIdParams }),
  projectController.rotateShareToken
);

// Tasks & Dependencies
router.post(
  '/projects/:id/tasks',
  requirePm,
  validate({ params: projectIdParams, body: createTaskBody }),
  taskController.createTask
);
router.put(
  '/projects/:id/tasks/:taskId',
  requirePm,
  validate({ params: taskParams, body: updateTaskBody }),
  taskController.updateTask
);
router.patch(
  '/projects/:id/tasks/:taskId/progress',
  requireFieldTeam,
  validate({ params: taskParams, body: updateTaskProgressBody }),
  taskController.updateTaskProgress
);
router.delete(
  '/projects/:id/tasks/:taskId',
  requirePm,
  validate({ params: taskParams }),
  taskController.deleteTask
);
router.put(
  '/projects/:id/tasks/:taskId/dependencies',
  requirePm,
  validate({ params: taskParams, body: replaceDependenciesBody }),
  taskController.replaceTaskDependencies
);

// Stakeholders (PM Only)
router.get(
  '/projects/:id/stakeholders',
  requirePm,
  validate({ params: projectIdParams }),
  stakeholderController.listStakeholders
);
router.post(
  '/projects/:id/stakeholders',
  requirePm,
  validate({ params: projectIdParams, body: createStakeholderBody }),
  stakeholderController.createStakeholder
);
router.put(
  '/projects/:id/stakeholders/:sid',
  requirePm,
  validate({ params: stakeholderParams, body: updateStakeholderBody }),
  stakeholderController.updateStakeholder
);
router.delete(
  '/projects/:id/stakeholders/:sid',
  requirePm,
  validate({ params: stakeholderParams }),
  stakeholderController.deleteStakeholder
);

// Project Multi-Role Members (PM Only)
router.get(
  '/projects/:id/members',
  requirePm,
  validate({ params: projectIdParams }),
  projectController.listProjectMembers
);
router.post(
  '/projects/:id/members',
  requirePm,
  validate({ params: projectIdParams, body: upsertMemberBody }),
  projectController.upsertProjectMember
);
router.delete(
  '/projects/:id/members/:memberUserId',
  requirePm,
  validate({ params: memberParams }),
  projectController.removeProjectMember
);

// HITL Approvals Read & Agent Trace Logs (PM Only)
router.get(
  '/projects/:id/approvals',
  requirePm,
  validate({ params: projectIdParams, query: approvalsQuery }),
  projectController.listProjectApprovals
);
router.post(
  '/projects/:id/approvals/:aid/decision',
  requirePm,
  validate({ params: approvalParams, body: approvalDecisionBody }),
  approvalController.decideApproval
);
router.get(
  '/projects/:id/agent-logs',
  requirePm,
  validate({ params: projectIdParams, query: agentLogsQuery }),
  projectController.listProjectAgentLogs
);

// Konfirmasi Dua Arah Subkontraktor (CONTRACTOR Only)
router.post(
  '/projects/:id/notices/:aid/acknowledge',
  requireRoles('CONTRACTOR'),
  validate({ params: approvalParams, body: contractorAckBody }),
  projectController.acknowledgeContractorNotice
);

export default router;
