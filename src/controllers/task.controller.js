import { sendSuccess } from '../utils/apiResponse.js';
import * as taskService from '../services/task.service.js';

export async function createTask(req, res, next) {
  try {
    const task = await taskService.createTask(
      req.validated.params.id,
      req.user.id,
      req.validated.body
    );
    return sendSuccess(res, task, { statusCode: 201 });
  } catch (err) {
    return next(err);
  }
}

export async function updateTask(req, res, next) {
  try {
    const result = await taskService.updateTask(
      req.validated.params.id,
      req.user.id,
      req.validated.params.taskId,
      req.validated.body
    );
    return sendSuccess(res, result);
  } catch (err) {
    return next(err);
  }
}

export async function deleteTask(req, res, next) {
  try {
    const deleted = await taskService.deleteTask(
      req.validated.params.id,
      req.user.id,
      req.validated.params.taskId
    );
    return sendSuccess(res, deleted);
  } catch (err) {
    return next(err);
  }
}

export async function replaceTaskDependencies(req, res, next) {
  try {
    const updated = await taskService.replaceTaskDependencies(
      req.validated.params.id,
      req.user.id,
      req.validated.params.taskId,
      req.validated.body.depends_on_ids
    );
    return sendSuccess(res, updated);
  } catch (err) {
    return next(err);
  }
}

export async function updateTaskProgress(req, res, next) {
  try {
    const updated = await taskService.updateTaskProgress(
      req.validated.params.id,
      req.user.id,
      req.validated.params.taskId,
      req.validated.body
    );
    return sendSuccess(res, updated);
  } catch (err) {
    return next(err);
  }
}
