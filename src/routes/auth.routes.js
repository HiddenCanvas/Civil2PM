import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate.js';
import { requireSameOrigin } from '../middleware/auth.js';
import { authRateLimiter } from '../middleware/rateLimiter.js';
import * as authController from '../controllers/auth.controller.js';

const router = Router();

const roleEnum = z.enum(['PM', 'SUPERVISOR', 'OWNER', 'CONTRACTOR']);

const registerBody = z.object({
  full_name: z.string().trim().min(2, 'Nama lengkap minimal 2 karakter.').max(120),
  email: z.string().trim().email('Format email tidak valid.').max(160),
  password: z
    .string()
    .min(8, 'Kata sandi minimal 8 karakter.')
    .max(128, 'Kata sandi maksimal 128 karakter.'),
  company_name: z.string().trim().max(150).nullable().optional(),
  role: roleEnum.optional().default('PM'),
});

const loginBody = z.object({
  email: z.string().trim().email('Format email tidak valid.').max(160),
  password: z.string().min(1, 'Kata sandi wajib diisi.').max(128),
});

const demoRoleEnum = z.enum(['PM', 'SUPERVISOR', 'OWNER', 'CONTRACTOR', 'ADMIN']);

const demoLoginBody = z
  .object({
    role: demoRoleEnum.optional().default('PM'),
  })
  .optional()
  .default({ role: 'PM' });

router.get('/me', authController.me);
router.post(
  '/register',
  requireSameOrigin,
  authRateLimiter,
  validate({ body: registerBody }),
  authController.register
);
router.post(
  '/login',
  requireSameOrigin,
  authRateLimiter,
  validate({ body: loginBody }),
  authController.login
);
router.post(
  '/demo-login',
  requireSameOrigin,
  authRateLimiter,
  validate({ body: demoLoginBody }),
  authController.demoLogin
);
router.post('/logout', requireSameOrigin, authController.logout);

export default router;
