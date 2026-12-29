import { sendSuccess } from '../utils/apiResponse.js';
import * as publicService from '../services/public.service.js';

export async function getPublicOwnerView(req, res, next) {
  try {
    const data = await publicService.getPublicOwnerView(req.validated.params.shareToken);
    return sendSuccess(res, data);
  } catch (err) {
    return next(err);
  }
}
