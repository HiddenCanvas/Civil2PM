import { sendSuccess } from '../utils/apiResponse.js';
import * as stakeholderService from '../services/stakeholder.service.js';

export async function listStakeholders(req, res, next) {
  try {
    const list = await stakeholderService.listProjectStakeholders(
      req.validated.params.id,
      req.user.id
    );
    return sendSuccess(res, list, { meta: { count: list.length } });
  } catch (err) {
    return next(err);
  }
}

export async function createStakeholder(req, res, next) {
  try {
    const created = await stakeholderService.createProjectStakeholder(
      req.validated.params.id,
      req.user.id,
      req.validated.body
    );
    return sendSuccess(res, created, { statusCode: 201 });
  } catch (err) {
    return next(err);
  }
}

export async function updateStakeholder(req, res, next) {
  try {
    const updated = await stakeholderService.updateProjectStakeholder(
      req.validated.params.id,
      req.user.id,
      req.validated.params.sid,
      req.validated.body
    );
    return sendSuccess(res, updated);
  } catch (err) {
    return next(err);
  }
}

export async function deleteStakeholder(req, res, next) {
  try {
    const removed = await stakeholderService.deleteProjectStakeholder(
      req.validated.params.id,
      req.user.id,
      req.validated.params.sid
    );
    return sendSuccess(res, removed);
  } catch (err) {
    return next(err);
  }
}
