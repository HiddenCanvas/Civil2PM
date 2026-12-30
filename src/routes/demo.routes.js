import { Router } from 'express';
import { requireAuth, requireSameOrigin } from '../middleware/auth.js';
import * as demoController from '../controllers/demo.controller.js';

const router = Router();

router.post('/demo/reset', requireSameOrigin, requireAuth, demoController.resetDemoData);

export default router;
