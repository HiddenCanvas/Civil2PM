(function initWorkspaceApp(global) {
  function renderSafeMarkdown(markdownText) {
    if (!markdownText) return '<p class="text-slate-400">Belum ada laporan status tersimpan.</p>';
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

  global.civil2pmWorkspace = function civil2pmWorkspace() {
    return {
      // Global UI state
      activeTab: 'ringkasan', // 'ringkasan' | 'jadwal' | 'persetujuan' | 'tim' | 'laporan'
      loading: true,
      busyAction: '',
      demoMode: true,
      currentUser: null,
      toasts: [],
      projectTypes: [],
      projects: [],
      activeProjectId: null,
      workspace: null,

      // Schedule view state
      scheduleView: 'gantt', // 'gantt' | 'table'
      ganttZoom: 'Day', // 'Day' | 'Week' | 'Month'
      tableAutoCascade: true,
      inlineEdits: {},
      impactedTaskSet: new Set(),

      // Natural language AI controls (text + voice command)
      incidentInput: '',
      clarificationMessage: '',
      lastCommandResult: null,
      voiceSupported: false,
      isListening: false,
      speechRecognition: null,
      readjustInput: '',

      // Approval Gate
      approvalFilter: 'PENDING',
      approvals: [],
      approvalEdits: {},
      submittingApprovals: {},

      // Agent Trace Logs
      agentLogs: [],
      logsNextCursor: null,
      logsHasMore: false,
      expandedLogIds: {},

      // Modals & Slide-Over Drawer
      taskDrawerOpen: false,
      taskDrawerMode: 'edit', // 'create' | 'edit'
      taskForm: {
        id: null,
        version: 1,
        title: '',
        phase_order: 1,
        stakeholder_id: '',
        start_date: '',
        duration_days: 5,
        progress_pct: 0,
        status: 'NOT_STARTED',
        depends_on_ids: [],
        auto_cascade: true,
      },

      initModalOpen: false,
      initForm: {
        project_type_code: 'PERUMAHAN',
        name: '',
        unit_spec: '',
        start_date: new Date().toISOString().slice(0, 10),
        target_end_date: '',
        daily_operational_cost: 1500000,
        special_constraints: '',
        auto_internal_alert: true,
        stakeholders: [
          {
            name: 'Pengawas Lapangan',
            category: 'INTERNAL',
            role_title: 'Pengawas Lapangan',
            email: '',
            telegram_chat_id: 'DEMO_TELEGRAM_ID',
          },
          {
            name: 'Subkon Struktur',
            category: 'EXTERNAL',
            role_title: 'Subkontraktor Sipil',
            email: 'subkon@example.com',
            telegram_chat_id: '',
          },
        ],
      },

      settingsModalOpen: false,
      settingsTab: 'general', // 'general' | 'stakeholders'
      settingsForm: {
        name: '',
        unit_spec: '',
        target_end_date: '',
        daily_operational_cost: 0,
        special_constraints: '',
        auto_internal_alert: true,
      },
      stakeholderForm: {
        id: null,
        name: '',
        category: 'EXTERNAL',
        role_title: '',
        email: '',
        telegram_chat_id: '',
        is_active: true,
      },
      memberForm: {
        email: '',
        member_role: 'SUPERVISOR',
        stakeholder_id: '',
      },

      async init() {
        const SpeechApi = global.SpeechRecognition || global.webkitSpeechRecognition;
        this.voiceSupported = Boolean(SpeechApi);

        const validTabs = ['ringkasan', 'jadwal', 'persetujuan', 'tim', 'laporan'];
        const hashTab = (global.location.hash || '').replace(/^#/, '');
        if (validTabs.includes(hashTab)) {
          this.activeTab = hashTab;
        }
        global.addEventListener('hashchange', () => {
          const next = (global.location.hash || '').replace(/^#/, '');
          if (validTabs.includes(next) && next !== this.activeTab) {
            this.activeTab = next;
            this.$nextTick(() => this.renderVisuals());
          }
        });

        this.loading = true;
        try {
          const meRes = await global.Civil2PMApi.authMe().catch(() => null);
          if (!meRes?.data?.authenticated) {
            global.location.replace('/login');
            return;
          }
          if (meRes.data.user.role !== 'PM' && meRes.data.user.role !== 'ADMIN') {
            global.location.replace(meRes.data.user.home_path || '/login');
            return;
          }
          this.currentUser = meRes.data.user;

          const [healthRes, typesRes, projRes] = await Promise.all([
            global.Civil2PMApi.getHealth().catch(() => null),
            global.Civil2PMApi.getProjectTypes().catch(() => ({ data: [] })),
            global.Civil2PMApi.listProjects(),
          ]);

          if (healthRes?.data) {
            this.demoMode = Boolean(healthRes.data.demo_mode);
          }
          this.projectTypes = typesRes?.data || [];
          this.projects = projRes?.data || [];

          const savedId = global.localStorage?.getItem('civil2pm_active_project');
          const match = this.projects.find((p) => p.id === savedId);
          this.activeProjectId = match?.id || this.projects[0]?.id || null;

          if (this.activeProjectId) {
            await this.loadActiveProject();
          }
        } catch (err) {
          this.handleApiError(err, 'Gagal memuat data awal');
        } finally {
          this.loading = false;
        }
      },

      handleApiError(err, prefix = '') {
        if (err?.status === 401 || err?.code === 'UNAUTHORIZED') {
          global.location.replace('/login');
          return;
        }
        const msg = err?.message || 'Terjadi kesalahan pada server.';
        this.notify('error', prefix ? `${prefix}: ${msg}` : msg);
      },

      async logoutUser() {
        this.busyAction = 'logout';
        try {
          await global.Civil2PMApi.authLogout().catch(() => null);
          try {
            global.localStorage?.removeItem('civil2pm_active_project');
          } catch {}
          global.location.replace('/login');
        } finally {
          this.busyAction = '';
        }
      },

      async deleteActiveProject() {
        const name = this.workspace?.project?.name || 'proyek ini';
        if (
          !global.confirm(
            `Hapus proyek "${name}" secara permanen? Seluruh fase pekerjaan, log agen, dan riwayat persetujuannya akan ikut terhapus.`
          )
        ) {
          return;
        }
        this.busyAction = 'delete-project';
        try {
          await global.Civil2PMApi.deleteProject(this.activeProjectId);
          this.settingsModalOpen = false;
          this.notify('success', `Proyek "${name}" berhasil dihapus.`);
          await this.refreshProjectList();
          const nextId = this.projects[0]?.id || null;
          if (nextId) {
            await this.selectProject(nextId);
          } else {
            this.activeProjectId = null;
            this.workspace = null;
            this.approvals = [];
            this.agentLogs = [];
            try {
              global.localStorage?.removeItem('civil2pm_active_project');
            } catch {}
          }
        } catch (err) {
          this.handleApiError(err);
        } finally {
          this.busyAction = '';
        }
      },

      notify(type, message) {
        const id = `${Date.now()}-${Math.random().toString(16).slice(2, 6)}`;
        this.toasts.push({ id, type, message });
        setTimeout(() => {
          this.toasts = this.toasts.filter((t) => t.id !== id);
        }, 5500);
      },

      formatRupiah,
      formatTimestamp,
      renderSafeMarkdown,

      async selectProject(projectId) {
        if (!projectId) return;
        this.activeProjectId = projectId;
        try {
          global.localStorage?.setItem('civil2pm_active_project', projectId);
        } catch {}
        this.clarificationMessage = '';
        await this.loadActiveProject();
      },

      async refreshProjectList() {
        const res = await global.Civil2PMApi.listProjects();
        this.projects = res.data || [];
      },

      async loadActiveProject() {
        if (!this.activeProjectId) return;
        try {
          const [wsRes, appRes, logRes] = await Promise.all([
            global.Civil2PMApi.getWorkspace(this.activeProjectId),
            global.Civil2PMApi.listApprovals(this.activeProjectId, this.approvalFilter),
            global.Civil2PMApi.listAgentLogs(this.activeProjectId, { limit: 30 }),
          ]);

          this.workspace = wsRes.data;
          this.approvals = appRes.data || [];
          this.agentLogs = logRes.data || [];
          this.logsNextCursor = logRes.meta?.next_cursor || null;
          this.logsHasMore = Boolean(logRes.meta?.has_more);

          this.syncInlineEdits();
          this.syncApprovalEdits();
          this.syncSettingsForm();

          this.impactedTaskSet = global.Civil2PMGantt.computeImpactedTaskIds(
            this.workspace.tasks || []
          );

          this.$nextTick(() => {
            this.renderVisuals();
          });
        } catch (err) {
          this.handleApiError(err, 'Gagal memuat workspace proyek');
        }
      },

      syncInlineEdits() {
        const map = {};
        for (const t of this.workspace?.tasks || []) {
          map[t.id] = {
            start_date: t.start_date,
            duration_days: t.duration_days,
            progress_pct: t.progress_pct,
            status: t.status,
            stakeholder_id: t.stakeholder_id || '',
          };
        }
        this.inlineEdits = map;
      },

      syncApprovalEdits() {
        const edits = {};
        for (const app of this.approvals) {
          if (app.action_type === 'SCHEDULE_RESYNC') {
            edits[app.id] = {
              edited_delay_days:
                app.incident?.delay_days ?? app.max_proposed_shift_days ?? 0,
              decision_note: app.decision_note || '',
            };
          } else if (app.action_type === 'EXTERNAL_EMAIL') {
            edits[app.id] = {
              edited_subject:
                app.email_draft?.final_subject || app.email_draft?.proposed_subject || '',
              edited_body: app.email_draft?.final_body || app.email_draft?.proposed_body || '',
              decision_note: app.decision_note || '',
            };
          }
        }
        this.approvalEdits = edits;
      },

      syncSettingsForm() {
        const p = this.workspace?.project;
        if (!p) return;
        this.settingsForm = {
          name: p.name,
          unit_spec: p.unit_spec,
          target_end_date: p.target_end_date || '',
          daily_operational_cost: Number(p.daily_operational_cost || 0),
          special_constraints: p.special_constraints || '',
          auto_internal_alert: Boolean(p.auto_internal_alert),
        };
      },

      setActiveTab(tab) {
        this.activeTab = tab;
        try {
          global.history.replaceState(null, '', `#${tab}`);
        } catch {}
        global.scrollTo({ top: 0, behavior: 'smooth' });
        this.$nextTick(() => {
          this.renderVisuals();
        });
      },

      get internalStakeholders() {
        return (this.workspace?.stakeholders || []).filter((s) => s.category === 'INTERNAL');
      },

      get externalStakeholders() {
        return (this.workspace?.stakeholders || []).filter((s) => s.category === 'EXTERNAL');
      },

      renderVisuals() {
        if (!this.workspace) return;
        if (this.activeTab === 'ringkasan') {
          global.Civil2PMCharts.renderStatusDonut('#status-donut-chart', this.workspace.metrics);
        }
        if (this.activeTab === 'jadwal' && this.scheduleView === 'gantt') {
          global.Civil2PMGantt.renderGantt({
            containerSelector: '#gantt-chart',
            tasks: this.workspace.tasks || [],
            viewMode: this.ganttZoom,
            onTaskClick: (task) => this.openTaskDrawer(task),
            onGhostClick: () => this.scrollToApprovalGate(),
          });
        }
      },

      setScheduleView(view) {
        this.scheduleView = view;
        if (view === 'gantt') {
          this.$nextTick(() => this.renderVisuals());
        }
      },

      setGanttZoom(mode) {
        this.ganttZoom = mode;
        global.Civil2PMGantt.changeViewMode(mode);
      },

      scrollToApprovalGate() {
        this.setActiveTab('persetujuan');
      },

      isTaskImpacted(taskId) {
        return this.impactedTaskSet.has(taskId);
      },

      getTaskTitleById(taskId) {
        const found = (this.workspace?.tasks || []).find((t) => t.id === taskId);
        return found ? found.title : taskId.slice(0, 8);
      },

      // ======================================================================
      // Inline Quick-Edit & Slide-Over Task Drawer
      // ======================================================================
      async saveInlineTask(task) {
        const draft = this.inlineEdits[task.id];
        if (!draft) return;

        this.busyAction = `task-${task.id}`;
        try {
          const res = await global.Civil2PMApi.updateTask(this.activeProjectId, task.id, {
            version: task.version,
            start_date: draft.start_date,
            duration_days: Number(draft.duration_days),
            progress_pct: Number(draft.progress_pct),
            status: draft.status,
            stakeholder_id: draft.stakeholder_id || null,
            auto_cascade: this.tableAutoCascade,
          });
          const cascadedCount = res.data?.cascaded_tasks?.length || 0;
          this.notify(
            'success',
            cascadedCount > 0
              ? `Fase "${task.title}" disimpan + ${cascadedCount} fase turunan otomatis digeser.`
              : `Fase "${task.title}" berhasil disimpan.`
          );
          await this.loadActiveProject();
        } catch (err) {
          this.handleApiError(err);
          if (err.code === 'VERSION_CONFLICT') {
            await this.loadActiveProject();
          }
        } finally {
          this.busyAction = '';
        }
      },

      openNewTaskDrawer() {
        const tasks = this.workspace?.tasks || [];
        const lastTask = tasks[tasks.length - 1];
        this.taskDrawerMode = 'create';
        this.taskForm = {
          id: null,
          version: 1,
          title: '',
          phase_order: tasks.length + 1,
          stakeholder_id: '',
          start_date: lastTask?.end_date || this.workspace?.project?.start_date || new Date().toISOString().slice(0, 10),
          duration_days: 5,
          progress_pct: 0,
          status: 'NOT_STARTED',
          depends_on_ids: lastTask ? [lastTask.id] : [],
          auto_cascade: true,
        };
        this.taskDrawerOpen = true;
      },

      openTaskDrawer(task) {
        this.taskDrawerMode = 'edit';
        this.taskForm = {
          id: task.id,
          version: task.version,
          title: task.title,
          phase_order: task.phase_order,
          stakeholder_id: task.stakeholder_id || '',
          start_date: task.start_date,
          duration_days: task.duration_days,
          progress_pct: task.progress_pct,
          status: task.status,
          depends_on_ids: [...(task.depends_on_ids || [])],
          auto_cascade: true,
        };
        this.taskDrawerOpen = true;
      },

      toggleTaskDependency(depId) {
        if (this.taskForm.depends_on_ids.includes(depId)) {
          this.taskForm.depends_on_ids = this.taskForm.depends_on_ids.filter((id) => id !== depId);
        } else {
          this.taskForm.depends_on_ids.push(depId);
        }
      },

      async saveTaskDrawer() {
        this.busyAction = 'save-drawer';
        try {
          if (this.taskDrawerMode === 'create') {
            await global.Civil2PMApi.createTask(this.activeProjectId, {
              title: this.taskForm.title,
              phase_order: Number(this.taskForm.phase_order),
              stakeholder_id: this.taskForm.stakeholder_id || null,
              start_date: this.taskForm.start_date,
              duration_days: Number(this.taskForm.duration_days),
              progress_pct: Number(this.taskForm.progress_pct),
              status: this.taskForm.status,
              depends_on_ids: this.taskForm.depends_on_ids,
            });
            this.notify('success', `Fase "${this.taskForm.title}" berhasil ditambahkan.`);
          } else {
            const res = await global.Civil2PMApi.updateTask(
              this.activeProjectId,
              this.taskForm.id,
              {
                version: this.taskForm.version,
                title: this.taskForm.title,
                phase_order: Number(this.taskForm.phase_order),
                stakeholder_id: this.taskForm.stakeholder_id || null,
                start_date: this.taskForm.start_date,
                duration_days: Number(this.taskForm.duration_days),
                progress_pct: Number(this.taskForm.progress_pct),
                status: this.taskForm.status,
                depends_on_ids: this.taskForm.depends_on_ids,
                auto_cascade: this.taskForm.auto_cascade,
              }
            );
            const cCount = res.data?.cascaded_tasks?.length || 0;
            this.notify(
              'success',
              cCount > 0
                ? `Fase diperbarui + ${cCount} fase turunan digeser otomatis.`
                : 'Perubahan fase berhasil disimpan.'
            );
          }

          this.taskDrawerOpen = false;
          await this.loadActiveProject();
        } catch (err) {
          this.handleApiError(err);
        } finally {
          this.busyAction = '';
        }
      },

      async deleteTaskById(task) {
        if (!global.confirm(`Hapus fase "${task.title}"? Relasi dependensi terkait ikut dihapus.`)) {
          return;
        }
        this.busyAction = `del-${task.id}`;
        try {
          await global.Civil2PMApi.deleteTask(this.activeProjectId, task.id);
          this.taskDrawerOpen = false;
          this.notify('success', `Fase "${task.title}" dihapus.`);
          await this.loadActiveProject();
        } catch (err) {
          this.handleApiError(err);
        } finally {
          this.busyAction = '';
        }
      },

      // ======================================================================
      // AI Agent Flows: Unified Command (Teks + Suara), Incident, Re-Adjust, Report
      // ======================================================================
      toggleVoiceCommand() {
        const SpeechApi = global.SpeechRecognition || global.webkitSpeechRecognition;
        if (!SpeechApi) {
          this.notify('info', 'Browser ini belum mendukung input suara. Silakan ketik perintah Anda.');
          return;
        }

        if (this.isListening && this.speechRecognition) {
          try {
            this.speechRecognition.stop();
          } catch {}
          this.isListening = false;
          return;
        }

        const recognition = new SpeechApi();
        recognition.lang = 'id-ID';
        recognition.interimResults = true;
        recognition.continuous = false;

        recognition.onstart = () => {
          this.isListening = true;
        };

        recognition.onresult = (event) => {
          let transcript = '';
          for (let i = 0; i < event.results.length; i += 1) {
            transcript += event.results[i][0].transcript;
          }
          if (transcript.trim()) {
            this.incidentInput = transcript.trim();
          }
        };

        recognition.onerror = (event) => {
          this.isListening = false;
          if (event.error !== 'aborted' && event.error !== 'no-speech') {
            this.notify('error', `Input suara gagal (${event.error}). Pastikan izin mikrofon aktif.`);
          }
        };

        recognition.onend = () => {
          this.isListening = false;
        };

        this.speechRecognition = recognition;
        try {
          recognition.start();
        } catch {
          this.isListening = false;
        }
      },

      async submitUnifiedCommand() {
        const text = this.incidentInput.trim();
        if (text.length < 4) {
          this.notify('error', 'Tuliskan atau ucapkan perintah minimal 4 karakter.');
          return;
        }
        if (this.isListening && this.speechRecognition) {
          try {
            this.speechRecognition.stop();
          } catch {}
          this.isListening = false;
        }

        this.busyAction = 'ai-command';
        this.clarificationMessage = '';
        this.lastCommandResult = null;

        try {
          const res = await global.Civil2PMApi.executeCommand(this.activeProjectId, text);
          const data = res.data;

          if (data.needs_clarification) {
            this.clarificationMessage = data.clarification_question;
            this.notify('info', 'Agen AI membutuhkan klarifikasi singkat.');
            return;
          }

          this.incidentInput = '';
          this.lastCommandResult = {
            summary: data.summary,
            intent_type: data.intent_type,
            actions_taken: data.actions_taken || [],
            recommended_tab: data.recommended_tab || null,
            provider: data.llm?.provider || null,
            latency_ms: data.llm?.latency_ms || null,
          };

          if (data.intent_type === 'INCIDENT_SLIPPAGE') {
            this.approvalFilter = 'PENDING';
          }

          await Promise.all([this.refreshProjectList(), this.loadActiveProject()]);
          this.notify('success', data.summary || 'Perintah AI berhasil dijalankan.');

          if (data.recommended_tab && data.recommended_tab !== this.activeTab) {
            this.$nextTick(() => this.setActiveTab(data.recommended_tab));
          }
        } catch (err) {
          this.handleApiError(err);
        } finally {
          this.busyAction = '';
        }
      },

      async submitIncidentReport() {
        return this.submitUnifiedCommand();
      },

      async submitAiReadjust() {
        const instruction = this.readjustInput.trim();
        if (instruction.length < 5) {
          this.notify('error', 'Tuliskan instruksi perubahan jadwal minimal 5 karakter.');
          return;
        }
        this.busyAction = 'readjust';
        try {
          const res = await global.Civil2PMApi.readjustWithAgent(this.activeProjectId, instruction);
          this.readjustInput = '';
          this.notify('success', `AI Re-Adjust selesai: ${res.data.change_summary}`);
          await this.loadActiveProject();
        } catch (err) {
          this.handleApiError(err);
        } finally {
          this.busyAction = '';
        }
      },

      async generateExecutiveReport() {
        this.busyAction = 'generate-report';
        try {
          const res = await global.Civil2PMApi.generateReport(this.activeProjectId);
          const source =
            res.data.generated_by === 'AI_AGENT' ? 'AI Agent' : 'Template Fallback Deterministik';
          this.notify('success', `Laporan status terbaru berhasil dibuat (${source}).`);
          await this.loadActiveProject();
        } catch (err) {
          this.handleApiError(err);
        } finally {
          this.busyAction = '';
        }
      },

      printExecutiveReport() {
        global.print();
      },

      // ======================================================================
      // Smart Project Initiation Modal (AI WBS atau Manual)
      // ======================================================================
      addInitStakeholderRow() {
        this.initForm.stakeholders.push({
          name: '',
          category: 'EXTERNAL',
          role_title: '',
          email: '',
          telegram_chat_id: '',
        });
      },

      removeInitStakeholderRow(idx) {
        this.initForm.stakeholders.splice(idx, 1);
      },

      async submitNewProject(useAi) {
        this.busyAction = useAi ? 'init-ai' : 'init-manual';
        try {
          const cleanedStakeholders = (this.initForm.stakeholders || [])
            .filter((s) => s.name.trim() && s.role_title.trim() && (s.email.trim() || s.telegram_chat_id.trim()))
            .map((s) => ({
              name: s.name.trim(),
              category: s.category,
              role_title: s.role_title.trim(),
              email: s.email.trim() || null,
              telegram_chat_id: s.telegram_chat_id.trim() || null,
            }));

          const body = {
            project_type_code: this.initForm.project_type_code,
            name: this.initForm.name.trim(),
            unit_spec: this.initForm.unit_spec.trim(),
            start_date: this.initForm.start_date,
            target_end_date: this.initForm.target_end_date || null,
            daily_operational_cost: Number(this.initForm.daily_operational_cost || 0),
            special_constraints: this.initForm.special_constraints.trim() || null,
            auto_internal_alert: Boolean(this.initForm.auto_internal_alert),
            stakeholders: cleanedStakeholders,
          };

          const res = useAi
            ? await global.Civil2PMApi.initiateWithAgent(body)
            : await global.Civil2PMApi.createProject(body);

          const newProjectId = useAi ? res.data.project.id : res.data.id;
          this.initModalOpen = false;
          this.initForm.name = '';
          this.initForm.unit_spec = '';
          this.initForm.special_constraints = '';

          await this.refreshProjectList();
          await this.selectProject(newProjectId);
          this.notify(
            'success',
            useAi
              ? `Proyek dibuat + ${res.data.tasks.length} fase WBS disusun otomatis oleh AI!`
              : 'Proyek manual berhasil dibuat.'
          );
        } catch (err) {
          this.handleApiError(err);
        } finally {
          this.busyAction = '';
        }
      },

      // ======================================================================
      // Approval Gate (Edit & Approve + Interactive Cost Recalculation)
      // ======================================================================
      async changeApprovalFilter(status) {
        this.approvalFilter = status;
        if (!this.activeProjectId) return;
        try {
          const res = await global.Civil2PMApi.listApprovals(this.activeProjectId, status);
          this.approvals = res.data || [];
          this.syncApprovalEdits();
        } catch (err) {
          this.handleApiError(err);
        }
      },

      computeLiveScheduleCost(approval) {
        const edit = this.approvalEdits[approval.id];
        const days = Math.max(
          0,
          Number(edit?.edited_delay_days ?? approval.max_proposed_shift_days ?? 0)
        );
        return days * Number(approval.daily_operational_cost || 0);
      },

      computeLiveCostDelta(approval) {
        const proposed = Number(approval.estimated_cost_impact || 0);
        const live = this.computeLiveScheduleCost(approval);
        return proposed - live;
      },

      isScheduleEdited(approval) {
        const edit = this.approvalEdits[approval.id];
        const baselineDays = approval.incident?.delay_days ?? approval.max_proposed_shift_days ?? 0;
        return edit && Number(edit.edited_delay_days) !== Number(baselineDays);
      },

      isEmailEdited(approval) {
        const edit = this.approvalEdits[approval.id];
        if (!edit || !approval.email_draft) return false;
        return (
          edit.edited_subject !== approval.email_draft.proposed_subject ||
          edit.edited_body !== approval.email_draft.proposed_body
        );
      },

      async submitApprovalDecision(approval, decision) {
        if (this.submittingApprovals[approval.id]) return;
        this.submittingApprovals[approval.id] = true;

        try {
          const edit = this.approvalEdits[approval.id] || {};
          const payload = {
            decision,
            decision_note: edit.decision_note?.trim() || null,
          };

          if (approval.action_type === 'SCHEDULE_RESYNC' && decision === 'EDIT_APPROVE') {
            payload.edited_delay_days = Math.max(0, Math.round(Number(edit.edited_delay_days || 0)));
          }

          if (approval.action_type === 'EXTERNAL_EMAIL' && decision === 'EDIT_APPROVE') {
            payload.edited_subject = edit.edited_subject;
            payload.edited_body = edit.edited_body;
          }

          const res = await global.Civil2PMApi.decideApproval(
            this.activeProjectId,
            approval.id,
            payload
          );

          if (decision === 'REJECT') {
            this.notify('info', `Usulan ${approval.action_type} ditolak. Tidak ada perubahan dieksekusi.`);
          } else if (approval.action_type === 'SCHEDULE_RESYNC') {
            const syncedCount = Number(res?.data?.synced_email_draft_count || 0);
            this.notify(
              'success',
              syncedCount > 0
                ? `Jadwal resmi proyek diperbarui + ${syncedCount} draf email eksternal otomatis disinkronkan ke tanggal baru.`
                : 'Jadwal resmi proyek berhasil diperbarui sesuai persetujuan PM!'
            );
          } else {
            this.notify('success', 'Email resmi berhasil dikirim ke stakeholder eksternal!');
          }

          await this.loadActiveProject();
        } catch (err) {
          this.handleApiError(err);
          // Refresh agar status FAILED & tombol Retry langsung muncul jika pengiriman email gagal
          await this.loadActiveProject();
        } finally {
          this.submittingApprovals[approval.id] = false;
        }
      },

      // ======================================================================
      // Agent Execution Trace (Accordion + Keyset Pagination)
      // ======================================================================
      toggleLogPayload(logId) {
        this.expandedLogIds[logId] = !this.expandedLogIds[logId];
      },

      async loadMoreLogs() {
        if (!this.logsNextCursor || this.busyAction === 'load-logs') return;
        this.busyAction = 'load-logs';
        try {
          const res = await global.Civil2PMApi.listAgentLogs(this.activeProjectId, {
            cursor: this.logsNextCursor,
            limit: 30,
          });
          this.agentLogs = [...this.agentLogs, ...(res.data || [])];
          this.logsNextCursor = res.meta?.next_cursor || null;
          this.logsHasMore = Boolean(res.meta?.has_more);
        } catch (err) {
          this.handleApiError(err);
        } finally {
          this.busyAction = '';
        }
      },

      // ======================================================================
      // Project Settings, Share Token, Stakeholders CRUD & Demo Reset
      // ======================================================================
      async saveProjectSettings(closeModal = false) {
        this.busyAction = 'save-settings';
        try {
          await global.Civil2PMApi.updateProject(this.activeProjectId, {
            name: this.settingsForm.name.trim(),
            unit_spec: this.settingsForm.unit_spec.trim(),
            target_end_date: this.settingsForm.target_end_date || null,
            daily_operational_cost: Number(this.settingsForm.daily_operational_cost || 0),
            special_constraints: this.settingsForm.special_constraints.trim() || null,
            auto_internal_alert: Boolean(this.settingsForm.auto_internal_alert),
          });
          if (closeModal) {
            this.settingsModalOpen = false;
          }
          this.notify('success', 'Pengaturan proyek & batas otonomi berhasil disimpan.');
          await this.refreshProjectList();
          await this.loadActiveProject();
        } catch (err) {
          this.handleApiError(err);
        } finally {
          this.busyAction = '';
        }
      },

      async rotatePublicToken() {
        if (!global.confirm('Putar ulang Public Owner Token? Tautan lama tidak akan bisa dibuka lagi.')) {
          return;
        }
        this.busyAction = 'rotate-token';
        try {
          await global.Civil2PMApi.rotateShareToken(this.activeProjectId);
          this.notify('success', 'Token Public Owner Link berhasil diperbarui.');
          await this.loadActiveProject();
        } catch (err) {
          this.handleApiError(err);
        } finally {
          this.busyAction = '';
        }
      },

      async copyPublicOwnerLink() {
        const token = this.workspace?.project?.public_share_token;
        if (!token) return;
        const url = `${global.location.origin}/owner/${token}`;
        try {
          await global.navigator.clipboard.writeText(url);
          this.notify('success', 'Tautan Public Owner Link disalin ke clipboard.');
        } catch {
          this.notify('info', `Salin manual: ${url}`);
        }
      },

      editStakeholder(st) {
        this.stakeholderForm = {
          id: st.id,
          name: st.name,
          category: st.category,
          role_title: st.role_title,
          email: st.email || '',
          telegram_chat_id: st.telegram_chat_id || '',
          is_active: Boolean(st.is_active),
        };
        this.$nextTick(() => {
          global.document.getElementById('stakeholder-form-section')?.scrollIntoView({
            behavior: 'smooth',
            block: 'center',
          });
        });
      },

      resetStakeholderForm() {
        this.stakeholderForm = {
          id: null,
          name: '',
          category: 'EXTERNAL',
          role_title: '',
          email: '',
          telegram_chat_id: '',
          is_active: true,
        };
      },

      async saveStakeholder() {
        this.busyAction = 'save-stakeholder';
        try {
          const payload = {
            name: this.stakeholderForm.name.trim(),
            category: this.stakeholderForm.category,
            role_title: this.stakeholderForm.role_title.trim(),
            email: this.stakeholderForm.email.trim() || null,
            telegram_chat_id: this.stakeholderForm.telegram_chat_id.trim() || null,
            is_active: Boolean(this.stakeholderForm.is_active),
          };

          if (this.stakeholderForm.id) {
            await global.Civil2PMApi.updateStakeholder(
              this.activeProjectId,
              this.stakeholderForm.id,
              payload
            );
            this.notify('success', `Kontak "${payload.name}" diperbarui.`);
          } else {
            await global.Civil2PMApi.createStakeholder(this.activeProjectId, payload);
            this.notify('success', `Kontak "${payload.name}" ditambahkan ke proyek.`);
          }

          this.resetStakeholderForm();
          await this.loadActiveProject();
        } catch (err) {
          this.handleApiError(err);
        } finally {
          this.busyAction = '';
        }
      },

      async deleteStakeholderById(st) {
        if (!global.confirm(`Hapus stakeholder "${st.name}" dari proyek ini?`)) return;
        this.busyAction = `del-st-${st.id}`;
        try {
          await global.Civil2PMApi.deleteStakeholder(this.activeProjectId, st.id);
          this.notify('success', `Stakeholder "${st.name}" dihapus dari proyek.`);
          await this.loadActiveProject();
        } catch (err) {
          this.handleApiError(err);
        } finally {
          this.busyAction = '';
        }
      },

      async saveProjectMember() {
        const email = this.memberForm.email.trim();
        if (!email) return;
        this.busyAction = 'save-member';
        try {
          await global.Civil2PMApi.upsertProjectMember(this.activeProjectId, {
            email,
            member_role: this.memberForm.member_role,
            stakeholder_id: this.memberForm.stakeholder_id || null,
          });
          this.notify('success', `Akses login (${this.memberForm.member_role}) diberikan ke ${email}.`);
          this.memberForm = { email: '', member_role: 'SUPERVISOR', stakeholder_id: '' };
          await this.loadActiveProject();
        } catch (err) {
          this.handleApiError(err);
        } finally {
          this.busyAction = '';
        }
      },

      async removeProjectMemberById(member) {
        if (!global.confirm(`Cabut akses login ${member.full_name} (${member.member_role}) dari proyek ini?`)) {
          return;
        }
        this.busyAction = `del-mem-${member.user_id}`;
        try {
          await global.Civil2PMApi.removeProjectMember(this.activeProjectId, member.user_id);
          this.notify('success', `Akses login ${member.full_name} telah dicabut.`);
          await this.loadActiveProject();
        } catch (err) {
          this.handleApiError(err);
        } finally {
          this.busyAction = '';
        }
      },

      async resetDemoWorkspace() {
        if (
          !global.confirm(
            'Reset seluruh data demo (Klaster Melati Residence) kembali ke kondisi awal?'
          )
        ) {
          return;
        }
        this.busyAction = 'reset-demo';
        try {
          const res = await global.Civil2PMApi.resetDemo();
          this.notify('success', `Data demo "${res.data.project_name}" berhasil dipulihkan.`);
          await this.refreshProjectList();
          await this.selectProject(res.data.project_id);
        } catch (err) {
          this.handleApiError(err);
        } finally {
          this.busyAction = '';
        }
      },
    };
  };
})(window);
