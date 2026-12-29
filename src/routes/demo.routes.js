import { Router } from 'express';
import * as demoController from '../controllers/demo.controller.js';

const router = Router();

router.post('/demo/reset', demoController.resetDemoData);

export default router;
