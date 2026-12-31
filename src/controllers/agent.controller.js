import { sendSuccess } from '../utils/apiResponse.js';
import * as orchestrator from '../services/agentOrchestrator.service.js';
import * as reportService from '../services/report.service.js';

export async function initiateProject(req, res, next) {
  try {
    const result = await orchestrator.initiateProjectWithAgent(req.user.id, req.validated.body);
    return sendSuccess(res, result, { statusCode: 201 });
  } catch (err) {
    return next(err);
  }
}

export async function reportIncident(req, res, next) {
  try {
    const result = await orchestrator.reportIncidentWithAgent(
      req.validated.params.id,
      req.user.id,
      req.validated.body
    );
    return sendSuccess(res, result);
  } catch (err) {
    return next(err);
  }
}

export async function readjustSchedule(req, res, next) {
  try {
    const result = await orchestrator.readjustScheduleWithAgent(
      req.validated.params.id,
      req.user.id,
      req.validated.body
    );
    return sendSuccess(res, result);
  } catch (err) {
    return next(err);
  }
}

export async function generateStatusReport(req, res, next) {
  try {
    const result = await reportService.generateStatusReport(
      req.validated.params.id,
      req.user.id
    );
    return sendSuccess(res, result, { statusCode: 201 });
  } catch (err) {
    return next(err);
  }
}

export async function executePmCommand(req, res, next) {
  try {
    const result = await orchestrator.executePmCommandWithAgent(
      req.validated.params.id,
      req.user.id,
      req.validated.body
    );
    return sendSuccess(res, result);
  } catch (err) {
    return next(err);
  }
}
