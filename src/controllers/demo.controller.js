import { sendSuccess } from '../utils/apiResponse.js';
import * as demoService from '../services/demo.service.js';

export async function resetDemoData(req, res, next) {
  try {
    const data = await demoService.resetDemoData(req.user.id);
    return sendSuccess(res, data);
  } catch (err) {
    return next(err);
  }
}
