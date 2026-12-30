import { sendSuccess } from '../utils/apiResponse.js';
import * as projectService from '../services/project.service.js';

export async function listProjectTypes(_req, res, next) {
  try {
    const types = await projectService.listProjectTypes();
    return sendSuccess(res, types);
  } catch (err) {
    return next(err);
  }
}

export async function listProjects(req, res, next) {
  try {
    const projects = await projectService.listProjects(req.user.id);
    return sendSuccess(res, projects, { meta: { count: projects.length } });
  } catch (err) {
    return next(err);
  }
}

export async function createProject(req, res, next) {
  try {
    const project = await projectService.createProject(req.user.id, req.validated.body);
    return sendSuccess(res, project, { statusCode: 201 });
  } catch (err) {
    return next(err);
  }
}

export async function getProjectWorkspace(req, res, next) {
  try {
    const workspace = await projectService.getProjectWorkspace(
      req.validated.params.id,
      req.user.id
    );
    return sendSuccess(res, workspace);
  } catch (err) {
    return next(err);
  }
}

export async function updateProject(req, res, next) {
  try {
    const updated = await projectService.updateProject(
      req.validated.params.id,
      req.user.id,
      req.validated.body
    );
    return sendSuccess(res, updated);
  } catch (err) {
    return next(err);
  }
}

export async function deleteProject(req, res, next) {
  try {
    const deleted = await projectService.deleteProject(req.validated.params.id, req.user.id);
    return sendSuccess(res, deleted);
  } catch (err) {
    return next(err);
  }
}

export async function rotateShareToken(req, res, next) {
  try {
    const rotated = await projectService.rotateShareToken(req.validated.params.id, req.user.id);
    return sendSuccess(res, rotated);
  } catch (err) {
    return next(err);
  }
}

export async function listProjectApprovals(req, res, next) {
  try {
    const approvals = await projectService.listProjectApprovals(
      req.validated.params.id,
      req.user.id,
      { status: req.validated.query?.status }
    );
    return sendSuccess(res, approvals, { meta: { count: approvals.length } });
  } catch (err) {
    return next(err);
  }
}

export async function listProjectAgentLogs(req, res, next) {
  try {
    const result = await projectService.listProjectAgentLogs(
      req.validated.params.id,
      req.user.id,
      {
        cursor: req.validated.query?.cursor,
        limit: req.validated.query?.limit,
      }
    );
    return sendSuccess(res, result.items, { meta: result.meta });
  } catch (err) {
    return next(err);
  }
}

export async function listProjectMembers(req, res, next) {
  try {
    const members = await projectService.listProjectMembers(
      req.validated.params.id,
      req.user.id
    );
    return sendSuccess(res, members, { meta: { count: members.length } });
  } catch (err) {
    return next(err);
  }
}

export async function upsertProjectMember(req, res, next) {
  try {
    const member = await projectService.upsertProjectMember(
      req.validated.params.id,
      req.user.id,
      req.validated.body
    );
    return sendSuccess(res, member, { statusCode: 201 });
  } catch (err) {
    return next(err);
  }
}

export async function removeProjectMember(req, res, next) {
  try {
    const result = await projectService.removeProjectMember(
      req.validated.params.id,
      req.user.id,
      req.validated.params.memberUserId
    );
    return sendSuccess(res, result);
  } catch (err) {
    return next(err);
  }
}

export async function acknowledgeContractorNotice(req, res, next) {
  try {
    const result = await projectService.acknowledgeContractorNotice(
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
