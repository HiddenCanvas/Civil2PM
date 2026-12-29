import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate.js';
import * as publicController from '../controllers/public.controller.js';

const router = Router();

const shareTokenParams = z.object({
  shareToken: z
    .string()
    .trim()
    .min(8, 'Share token tidak valid.')
    .max(64, 'Share token tidak valid.')
    .regex(/^[A-Za-z0-9_-]+$/, 'Format share token tidak valid.'),
});

router.get(
  '/public/owner/:shareToken',
  validate({ params: shareTokenParams }),
  publicController.getPublicOwnerView
);

export default router;
