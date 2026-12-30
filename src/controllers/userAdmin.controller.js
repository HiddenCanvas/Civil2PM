import { sendSuccess } from '../utils/apiResponse.js';
import * as userAdminService from '../services/userAdmin.service.js';

export async function listUsers(req, res, next) {
  try {
    const result = await userAdminService.listUsers(req.validated?.query || {});
    return sendSuccess(res, result.items, {
      meta: {
        count: result.items.length,
        summary: result.summary,
      },
    });
  } catch (err) {
    return next(err);
  }
}

export async function createUser(req, res, next) {
  try {
    const user = await userAdminService.createUserByAdmin(req.validated.body);
    return sendSuccess(res, { user }, { statusCode: 201 });
  } catch (err) {
    return next(err);
  }
}

export async function updateUser(req, res, next) {
  try {
    const result = await userAdminService.updateUserByAdmin(
      req.user.id,
      req.validated.params.userId,
      req.validated.body
    );
    return sendSuccess(res, result);
  } catch (err) {
    return next(err);
  }
}

export async function deleteUser(req, res, next) {
  try {
    const result = await userAdminService.deleteUserByAdmin(
      req.user.id,
      req.validated.params.userId
    );
    return sendSuccess(res, result);
  } catch (err) {
    return next(err);
  }
}

export async function listProjectsOverview(_req, res, next) {
  try {
    const projects = await userAdminService.listAllProjectsOverview();
    return sendSuccess(res, projects, { meta: { count: projects.length } });
  } catch (err) {
    return next(err);
  }
}
