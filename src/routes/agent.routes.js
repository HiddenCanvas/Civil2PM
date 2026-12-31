import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, requireRoles, requireSameOrigin } from '../middleware/auth.js';
import { agentRateLimiter } from '../middleware/rateLimiter.js';
import { validate } from '../middleware/validate.js';
import { isValidIsoDate } from '../utils/dateUtc.js';
import * as agentController from '../controllers/agent.controller.js';

const router = Router();

// Seluruh endpoint /api/agent/* wajib login, terlindungi CSRF, dan rate-limited per user (DB-backed)
router.use(requireSameOrigin, requireAuth, agentRateLimiter);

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

const initiateBody = z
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
            category: z.enum(['INTERNAL', 'EXTERNAL']),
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

const reportIncidentBody = z.object({
  raw_text: z
    .string()
    .trim()
    .min(5, 'Laporan kendala minimal 5 karakter.')
    .max(1500, 'Laporan kendala maksimal 1500 karakter.'),
});

const readjustBody = z.object({
  instruction: z
    .string()
    .trim()
    .min(5, 'Instruksi AI Re-Adjust minimal 5 karakter.')
    .max(1000, 'Instruksi AI Re-Adjust maksimal 1000 karakter.'),
});

const commandBody = z.object({
  command: z
    .string()
    .trim()
    .min(4, 'Perintah AI minimal 4 karakter.')
    .max(1500, 'Perintah AI maksimal 1500 karakter.'),
});

const requirePm = requireRoles('PM', 'ADMIN');
const requireFieldTeam = requireRoles('PM', 'SUPERVISOR', 'ADMIN');

router.post('/initiate', requirePm, validate({ body: initiateBody }), agentController.initiateProject);

router.post(
  '/projects/:id/report-incident',
  requireFieldTeam,
  validate({ params: projectIdParams, body: reportIncidentBody }),
  agentController.reportIncident
);

router.post(
  '/projects/:id/readjust',
  requirePm,
  validate({ params: projectIdParams, body: readjustBody }),
  agentController.readjustSchedule
);

router.post(
  '/projects/:id/generate-report',
  requirePm,
  validate({ params: projectIdParams }),
  agentController.generateStatusReport
);

router.post(
  '/projects/:id/command',
  requirePm,
  validate({ params: projectIdParams, body: commandBody }),
  agentController.executePmCommand
);

export default router;
