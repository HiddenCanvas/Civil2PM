import { sendSuccess } from '../utils/apiResponse.js';
import * as demoService from '../services/demo.service.js';

export async function resetDemoData(_req, res, next) {
  try {
    const data = await demoService.resetDemoData();
    return sendSuccess(res, data);
  } catch (err) {
    return next(err);
  }
}
