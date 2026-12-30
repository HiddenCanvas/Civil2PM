import { sendSuccess } from '../utils/apiResponse.js';
import * as approvalService from '../services/approval.service.js';

export async function decideApproval(req, res, next) {
  try {
    const result = await approvalService.decideApproval(
      req.validated.params.id,
      req.user.id,
      req.validated.params.aid,
      req.validated.body
    );
    return sendSuccess(res, result);
  } catch (err) {
    return next(err);
  }
}
