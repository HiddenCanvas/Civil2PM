import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, requireRoles, requireSameOrigin } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import * as userAdminController from '../controllers/userAdmin.controller.js';

const router = Router();

// Seluruh manajemen akun global khusus role ADMIN + anti-CSRF
router.use(requireSameOrigin, requireAuth, requireRoles('ADMIN'));

const uuidParams = z.object({
  userId: z.string().uuid('userId harus berupa UUID yang valid.'),
});

const globalRoleEnum = z.enum(['PM', 'SUPERVISOR', 'OWNER', 'CONTRACTOR', 'ADMIN']);

const listUsersQuery = z.object({
  search: z.string().trim().max(120).optional().default(''),
  role: z.enum(['ALL', 'PM', 'SUPERVISOR', 'OWNER', 'CONTRACTOR', 'ADMIN']).optional().default('ALL'),
  status: z.enum(['ALL', 'ACTIVE', 'INACTIVE']).optional().default('ALL'),
});

const createUserBody = z.object({
  full_name: z.string().trim().min(2, 'Nama lengkap minimal 2 karakter.').max(120),
  email: z.string().trim().email('Format email tidak valid.').max(160),
  password: z
    .string()
    .min(8, 'Kata sandi minimal 8 karakter.')
    .max(128, 'Kata sandi maksimal 128 karakter.'),
  company_name: z.string().trim().max(150).nullable().optional(),
  role: globalRoleEnum.default('PM'),
  is_active: z.boolean().optional().default(true),
});

const updateUserBody = z
  .object({
    full_name: z.string().trim().min(2).max(120).optional(),
    email: z.string().trim().email('Format email tidak valid.').max(160).optional(),
    company_name: z.string().trim().max(150).nullable().optional(),
    role: globalRoleEnum.optional(),
    is_active: z.boolean().optional(),
    new_password: z
      .union([
        z.string().min(8, 'Kata sandi baru minimal 8 karakter.').max(128),
        z.literal(''),
      ])
      .optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'Minimal satu field harus diisi untuk memperbarui akun.',
  });

router.get('/users', validate({ query: listUsersQuery }), userAdminController.listUsers);
router.post('/users', validate({ body: createUserBody }), userAdminController.createUser);
router.patch(
  '/users/:userId',
  validate({ params: uuidParams, body: updateUserBody }),
  userAdminController.updateUser
);
router.delete('/users/:userId', validate({ params: uuidParams }), userAdminController.deleteUser);
router.get('/projects', userAdminController.listProjectsOverview);

export default router;
