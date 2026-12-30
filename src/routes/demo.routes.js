import { Router } from 'express';
import { requireAuth, requireRoles, requireSameOrigin } from '../middleware/auth.js';
import * as demoController from '../controllers/demo.controller.js';

const router = Router();

router.post(
  '/demo/reset',
  requireSameOrigin,
  requireAuth,
  requireRoles('PM', 'ADMIN'),
  demoController.resetDemoData
);

export default router;
