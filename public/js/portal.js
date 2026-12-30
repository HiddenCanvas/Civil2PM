(function initRolePortal(global) {
  function renderSafeMarkdown(markdownText) {
    if (!markdownText) return '<p class="text-slate-500">Belum ada laporan status terbaru.</p>';
    const rawHtml =
      typeof global.marked?.parse === 'function'
        ? global.marked.parse(String(markdownText))
        : `<pre>${String(markdownText)
            .replaceAll('&', '&amp;')
            .replaceAll('<', '&lt;')
            .replaceAll('>', '&gt;')}</pre>`;
    if (typeof global.DOMPurify?.sanitize === 'function') {
      return global.DOMPurify.sanitize(rawHtml);
    }
    return rawHtml;
  }

  function formatRupiah(amount) {
    return `Rp ${Math.round(Number(amount) || 0).toLocaleString('id-ID')}`;
  }

  function formatTimestamp(iso) {
    if (!iso) return '-';
    try {
      return new Date(iso).toLocaleString('id-ID', {
        day: '2-digit',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      });
    } catch {
      return iso;
    }
  }

  global.civil2pmPortal = function civil2pmPortal(expectedRole, defaultTab) {
    return {
      expectedRole,
      activeTab: defaultTab,
      loading: true,
      busyAction: '',
      currentUser: null,
      projects: [],
      activeProjectId: null,
      workspace: null,
      toasts: [],

      // Supervisor state
      incidentInput: '',
      clarificationMessage: '',
      progressDrafts: {},

      // Contractor acknowledgment notes per approval_id
      ackNotes: {},

      // Gantt zoom for Supervisor & Owner
      ganttZoom: 'Day',

      formatRupiah,
      formatTimestamp,
      renderSafeMarkdown,

      notify(type, message) {
        const id = `${Date.now()}-${Math.random().toString(16).slice(2, 6)}`;
        this.toasts.push({ id, type, message });
        setTimeout(() => {
          this.toasts = this.toasts.filter((t) => t.id !== id);
        }, 5500);
      },

      handleApiError(err, prefix = '') {
        if (err?.status === 401 || err?.code === 'UNAUTHORIZED') {
          global.location.replace('/login');
          return;
        }
        const msg = err?.message || 'Terjadi kesalahan pada server.';
        this.notify('error', prefix ? `${prefix}: ${msg}` : msg);
      },

      async init() {
        this.loading = true;
        try {
          const meRes = await global.Civil2PMApi.authMe().catch(() => null);
          if (!meRes?.data?.authenticated) {
            global.location.replace('/login');
            return;
          }

          const user = meRes.data.user;
          if (user.role !== this.expectedRole) {
            global.location.replace(user.home_path || '/workspace');
            return;
          }
          this.currentUser = user;

          const projRes = await global.Civil2PMApi.listProjects();
          this.projects = projRes.data || [];
          this.activeProjectId = this.projects[0]?.id || null;

          if (this.activeProjectId) {
            await this.loadWorkspace();
          }
        } catch (err) {
          this.handleApiError(err, 'Gagal memuat portal');
        } finally {
          this.loading = false;
        }
      },

      async selectProject(projectId) {
        if (!projectId) return;
        this.activeProjectId = projectId;
        this.clarificationMessage = '';
        await this.loadWorkspace();
      },

      async loadWorkspace() {
        if (!this.activeProjectId) return;
        try {
          const res = await global.Civil2PMApi.getWorkspace(this.activeProjectId);
          this.workspace = res.data;
          this.syncProgressDrafts();
          this.syncAckNotes();
          this.$nextTick(() => this.renderVisuals());
        } catch (err) {
          this.handleApiError(err, 'Gagal memuat data proyek');
        }
      },

      syncAckNotes() {
        const notes = {};
        for (const n of this.workspace?.contractor_notices || []) {
          notes[n.approval_id] = n.acknowledgment_note || '';
        }
        this.ackNotes = notes;
      },

      printExecutiveReport() {
        global.print();
      },

      async submitContractorAck(notice, responseStatus) {
        this.busyAction = `ack-${notice.approval_id}`;
        try {
          await global.Civil2PMApi.acknowledgeNotice(this.activeProjectId, notice.approval_id, {
            response_status: responseStatus,
            response_note: (this.ackNotes[notice.approval_id] || '').trim() || null,
          });
          this.notify(
            'success',
            responseStatus === 'CONFIRMED'
              ? 'Konfirmasi kesanggupan berhasil dikirim ke Project Manager.'
              : 'Permintaan diskusi berhasil dicatat untuk ditinjau Project Manager.'
          );
          await this.loadWorkspace();
        } catch (err) {
          this.handleApiError(err);
        } finally {
          this.busyAction = '';
        }
      },

      syncProgressDrafts() {
        const drafts = {};
        for (const t of this.workspace?.tasks || []) {
          drafts[t.id] = {
            progress_pct: Number(t.progress_pct || 0),
            status: t.status,
          };
        }
        this.progressDrafts = drafts;
      },

      setActiveTab(tab) {
        this.activeTab = tab;
        global.scrollTo({ top: 0, behavior: 'smooth' });
        this.$nextTick(() => this.renderVisuals());
      },

      setGanttZoom(mode) {
        this.ganttZoom = mode;
        if (global.Civil2PMGantt?.changeViewMode) {
          global.Civil2PMGantt.changeViewMode(mode);
        }
      },

      renderVisuals() {
        if (!this.workspace) return;

        if (
          this.expectedRole === 'OWNER' &&
          this.activeTab === 'ringkasan' &&
          global.Civil2PMCharts?.renderStatusDonut
        ) {
          global.Civil2PMCharts.renderStatusDonut('#portal-owner-donut', this.workspace.metrics);
        }

        if (
          (this.expectedRole === 'OWNER' || this.expectedRole === 'SUPERVISOR') &&
          this.activeTab === 'jadwal' &&
          global.Civil2PMGantt?.renderGantt
        ) {
          global.Civil2PMGantt.renderGantt({
            containerSelector: '#portal-gantt-chart',
            tasks: this.workspace.tasks || [],
            viewMode: this.ganttZoom,
            readonly: true,
          });
        }
      },

      // Supervisor Actions
      async submitFieldIncident() {
        const text = this.incidentInput.trim();
        if (text.length < 5) {
          this.notify('error', 'Tuliskan kendala lapangan minimal 5 karakter.');
          return;
        }
        this.busyAction = 'report-incident';
        this.clarificationMessage = '';
        try {
          const res = await global.Civil2PMApi.reportIncident(this.activeProjectId, text);
          const data = res.data;
          if (data.needs_clarification) {
            this.clarificationMessage = data.clarification_question;
            this.notify('info', 'Agen AI membutuhkan klarifikasi fase pekerjaan.');
          } else {
            this.incidentInput = '';
            const affected = data.cascade?.summary?.affected_task_count || 0;
            this.notify(
              'success',
              `Kendala berhasil dilaporkan (${affected} fase terdampak). Usulan revisi jadwal telah diteruskan ke antrean persetujuan Project Manager.`
            );
          }
          await this.loadWorkspace();
        } catch (err) {
          this.handleApiError(err);
        } finally {
          this.busyAction = '';
        }
      },

      async saveFieldProgress(task) {
        const draft = this.progressDrafts[task.id];
        if (!draft) return;
        this.busyAction = `prog-${task.id}`;
        try {
          await global.Civil2PMApi.updateTaskProgress(this.activeProjectId, task.id, {
            version: task.version,
            progress_pct: Number(draft.progress_pct),
            status: draft.status,
          });
          this.notify('success', `Progres "${task.title}" diperbarui (${draft.progress_pct}%).`);
          await this.loadWorkspace();
        } catch (err) {
          this.handleApiError(err);
          if (err.code === 'VERSION_CONFLICT') {
            await this.loadWorkspace();
          }
        } finally {
          this.busyAction = '';
        }
      },

      async logoutUser() {
        this.busyAction = 'logout';
        try {
          await global.Civil2PMApi.authLogout().catch(() => null);
          global.location.replace('/login');
        } finally {
          this.busyAction = '';
        }
      },
    };
  };
})(window);
