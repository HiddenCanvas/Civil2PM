(function initApiClient(global) {
  async function request(path, options = {}) {
    const headers = {
      Accept: 'application/json',
      ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {}),
    };

    const response = await fetch(path, {
      credentials: 'same-origin',
      ...options,
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });

    let payload = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }

    if (!response.ok || !payload || payload.success === false) {
      const code = payload?.error?.code || `HTTP_${response.status}`;
      const message =
        payload?.error?.message ||
        `Permintaan gagal dengan status ${response.status}.`;
      const err = new Error(message);
      err.code = code;
      err.status = response.status;
      throw err;
    }

    return payload;
  }

  global.Civil2PMApi = {
    getHealth: () => request('/api/health'),
    getProjectTypes: () => request('/api/project-types'),

    // Auth endpoints
    authMe: () => request('/api/auth/me'),
    authRegister: (body) => request('/api/auth/register', { method: 'POST', body }),
    authLogin: (body) => request('/api/auth/login', { method: 'POST', body }),
    authDemoLogin: (role = 'PM') =>
      request('/api/auth/demo-login', { method: 'POST', body: { role } }),
    authLogout: () => request('/api/auth/logout', { method: 'POST' }),

    // Global User Account CRUD (ADMIN only)
    adminListUsers: ({ search = '', role = 'ALL', status = 'ALL' } = {}) => {
      const params = new URLSearchParams();
      if (search) params.set('search', search);
      if (role) params.set('role', role);
      if (status) params.set('status', status);
      return request(`/api/admin/users?${params.toString()}`);
    },
    adminCreateUser: (body) => request('/api/admin/users', { method: 'POST', body }),
    adminUpdateUser: (userId, body) =>
      request(`/api/admin/users/${encodeURIComponent(userId)}`, { method: 'PATCH', body }),
    adminDeleteUser: (userId) =>
      request(`/api/admin/users/${encodeURIComponent(userId)}`, { method: 'DELETE' }),
    adminListProjects: () => request('/api/admin/projects'),

    listProjects: () => request('/api/projects'),
    createProject: (body) => request('/api/projects', { method: 'POST', body }),
    getWorkspace: (projectId) => request(`/api/projects/${encodeURIComponent(projectId)}/workspace`),
    updateProject: (projectId, body) =>
      request(`/api/projects/${encodeURIComponent(projectId)}`, { method: 'PATCH', body }),
    deleteProject: (projectId) =>
      request(`/api/projects/${encodeURIComponent(projectId)}`, { method: 'DELETE' }),
    rotateShareToken: (projectId) =>
      request(`/api/projects/${encodeURIComponent(projectId)}/share-token/rotate`, {
        method: 'POST',
      }),

    createTask: (projectId, body) =>
      request(`/api/projects/${encodeURIComponent(projectId)}/tasks`, { method: 'POST', body }),
    updateTask: (projectId, taskId, body) =>
      request(
        `/api/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(taskId)}`,
        { method: 'PUT', body }
      ),
    updateTaskProgress: (projectId, taskId, body) =>
      request(
        `/api/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(taskId)}/progress`,
        { method: 'PATCH', body }
      ),
    deleteTask: (projectId, taskId) =>
      request(
        `/api/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(taskId)}`,
        { method: 'DELETE' }
      ),
    replaceDependencies: (projectId, taskId, dependsOnIds) =>
      request(
        `/api/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(taskId)}/dependencies`,
        { method: 'PUT', body: { depends_on_ids: dependsOnIds } }
      ),

    listStakeholders: (projectId) =>
      request(`/api/projects/${encodeURIComponent(projectId)}/stakeholders`),
    createStakeholder: (projectId, body) =>
      request(`/api/projects/${encodeURIComponent(projectId)}/stakeholders`, {
        method: 'POST',
        body,
      }),
    updateStakeholder: (projectId, sid, body) =>
      request(
        `/api/projects/${encodeURIComponent(projectId)}/stakeholders/${encodeURIComponent(sid)}`,
        { method: 'PUT', body }
      ),
    deleteStakeholder: (projectId, sid) =>
      request(
        `/api/projects/${encodeURIComponent(projectId)}/stakeholders/${encodeURIComponent(sid)}`,
        { method: 'DELETE' }
      ),

    listProjectMembers: (projectId) =>
      request(`/api/projects/${encodeURIComponent(projectId)}/members`),
    upsertProjectMember: (projectId, body) =>
      request(`/api/projects/${encodeURIComponent(projectId)}/members`, {
        method: 'POST',
        body,
      }),
    removeProjectMember: (projectId, memberUserId) =>
      request(
        `/api/projects/${encodeURIComponent(projectId)}/members/${encodeURIComponent(memberUserId)}`,
        { method: 'DELETE' }
      ),

    listApprovals: (projectId, status = 'PENDING') =>
      request(
        `/api/projects/${encodeURIComponent(projectId)}/approvals?status=${encodeURIComponent(status)}`
      ),
    decideApproval: (projectId, approvalId, body) =>
      request(
        `/api/projects/${encodeURIComponent(projectId)}/approvals/${encodeURIComponent(approvalId)}/decision`,
        { method: 'POST', body }
      ),
    acknowledgeNotice: (projectId, approvalId, body) =>
      request(
        `/api/projects/${encodeURIComponent(projectId)}/notices/${encodeURIComponent(approvalId)}/acknowledge`,
        { method: 'POST', body }
      ),

    listAgentLogs: (projectId, { cursor = null, limit = 30 } = {}) => {
      const params = new URLSearchParams({ limit: String(limit) });
      if (cursor) params.set('cursor', cursor);
      return request(
        `/api/projects/${encodeURIComponent(projectId)}/agent-logs?${params.toString()}`
      );
    },

    initiateWithAgent: (body) => request('/api/agent/initiate', { method: 'POST', body }),
    reportIncident: (projectId, rawText) =>
      request(`/api/agent/projects/${encodeURIComponent(projectId)}/report-incident`, {
        method: 'POST',
        body: { raw_text: rawText },
      }),
    readjustWithAgent: (projectId, instruction) =>
      request(`/api/agent/projects/${encodeURIComponent(projectId)}/readjust`, {
        method: 'POST',
        body: { instruction },
      }),
    generateReport: (projectId) =>
      request(`/api/agent/projects/${encodeURIComponent(projectId)}/generate-report`, {
        method: 'POST',
      }),
    executeCommand: (projectId, command) =>
      request(`/api/agent/projects/${encodeURIComponent(projectId)}/command`, {
        method: 'POST',
        body: { command },
      }),

    getPublicOwner: (shareToken) =>
      request(`/api/public/owner/${encodeURIComponent(shareToken)}`),
    resetDemo: () => request('/api/demo/reset', { method: 'POST' }),
  };
})(window);
