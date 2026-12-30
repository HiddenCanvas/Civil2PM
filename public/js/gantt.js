(function initGanttModule(global) {
  let ganttInstance = null;

  function escapeHtml(str) {
    return String(str ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;');
  }

  /**
   * Menentukan himpunan task turunan (downstream) yang terdampak oleh fase DELAYED
   * atau yang sedang memiliki Ghost Bar usulan pergeseran.
   */
  function computeImpactedTaskIds(tasks) {
    const delayedRoots = new Set(
      tasks.filter((t) => t.status === 'DELAYED').map((t) => t.id)
    );
    const dependentsMap = new Map();
    for (const t of tasks) {
      for (const depId of t.depends_on_ids || []) {
        if (!dependentsMap.has(depId)) dependentsMap.set(depId, []);
        dependentsMap.get(depId).push(t.id);
      }
    }

    const impacted = new Set();
    const queue = Array.from(delayedRoots);
    while (queue.length > 0) {
      const curr = queue.shift();
      for (const childId of dependentsMap.get(curr) || []) {
        if (!impacted.has(childId) && !delayedRoots.has(childId)) {
          impacted.add(childId);
          queue.push(childId);
        }
      }
    }

    for (const t of tasks) {
      if (t.ghost_shift_days > 0 && t.status !== 'DELAYED') {
        impacted.add(t.id);
      }
    }
    return impacted;
  }

  function pickCustomClass(task, impactedIds) {
    if (task.status === 'DELAYED') return 'bar-delayed';
    if (impactedIds.has(task.id)) return 'bar-impacted';
    if (task.status === 'COMPLETED') return 'bar-completed';
    if (task.status === 'IN_PROGRESS') return 'bar-in-progress';
    return 'bar-not-started';
  }

  function renderGantt({
    containerSelector,
    tasks,
    viewMode = 'Day',
    readonly = false,
    onTaskClick,
    onGhostClick,
  }) {
    const container = document.querySelector(containerSelector);
    if (!container) return;

    container.innerHTML = '';
    ganttInstance = null;

    if (!Array.isArray(tasks) || tasks.length === 0) {
      container.innerHTML =
        '<div class="p-8 text-center text-sm text-slate-500">Belum ada fase pekerjaan. Tambahkan fase manual atau gunakan Smart Project Initiation AI.</div>';
      return;
    }

    if (typeof global.Gantt !== 'function') {
      container.innerHTML =
        '<div class="p-6 text-center text-sm text-amber-700 bg-amber-50">Library Frappe Gantt gagal dimuat dari CDN. Gunakan Mode Tabel di atas untuk mengelola jadwal.</div>';
      return;
    }

    const impactedIds = computeImpactedTaskIds(tasks);
    const metaById = new Map();
    const ganttTasks = [];

    for (const t of tasks) {
      const customClass = pickCustomClass(t, impactedIds);
      const isImpacted = impactedIds.has(t.id);
      const shiftLabel =
        t.ghost_shift_days && t.ghost_shift_days > 0 ? ` (+${t.ghost_shift_days}h)` : '';

      metaById.set(t.id, { type: 'real', task: t, isImpacted });

      ganttTasks.push({
        id: t.id,
        name: `${t.phase_order}. ${t.title}${shiftLabel}`,
        start: t.start_date,
        end: t.end_date,
        progress: Number(t.progress_pct || 0),
        dependencies: (t.depends_on_ids || []).join(', '),
        custom_class: customClass,
      });

      // Trik Ghost Bar Frappe Gantt: bar kedua dengan ID ghost_<taskId> & class .bar-ghost
      if (t.ghost_start_date && t.ghost_end_date) {
        const ghostId = `ghost_${t.id}`;
        const gShift = t.ghost_shift_days ?? 0;
        metaById.set(ghostId, { type: 'ghost', task: t });

        ganttTasks.push({
          id: ghostId,
          name: `↳ Usulan HITL (${gShift >= 0 ? '+' : ''}${gShift} hari): ${t.title}`,
          start: t.ghost_start_date,
          end: t.ghost_end_date,
          progress: 0,
          dependencies: t.id,
          custom_class: 'bar-ghost',
        });
      }
    }

    const svgEl = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    container.appendChild(svgEl);

    ganttInstance = new global.Gantt(svgEl, ganttTasks, {
      view_mode: viewMode,
      date_format: 'YYYY-MM-DD',
      bar_height: 28,
      padding: 18,
      popup_trigger: 'mouseover',
      on_click: (gTask) => {
        const meta = metaById.get(gTask.id);
        if (!meta) return;
        if (meta.type === 'ghost') {
          if (typeof onGhostClick === 'function') onGhostClick(meta.task);
        } else if (typeof onTaskClick === 'function') {
          onTaskClick(meta.task);
        }
      },
      custom_popup_html: (gTask) => {
        const meta = metaById.get(gTask.id);
        if (!meta) return '';
        const t = meta.task;

        if (meta.type === 'ghost') {
          return `
            <div class="p-3 min-w-[230px] text-xs">
              <div class="font-bold text-amber-300 mb-1">Ghost Bar — Usulan Revisi (Menunggu Approval)</div>
              <div class="font-semibold text-white mb-1">${escapeHtml(t.title)}</div>
              <div class="text-slate-300">Jadwal Resmi: ${escapeHtml(t.start_date)} s.d. ${escapeHtml(t.end_date)}</div>
              <div class="text-amber-200 font-semibold">Usulan Baru: ${escapeHtml(t.ghost_start_date)} s.d. ${escapeHtml(t.ghost_end_date)} (+${escapeHtml(t.ghost_shift_days)} hari)</div>
              ${readonly ? '<div class="mt-2 text-[11px] text-slate-400">Menunggu persetujuan Project Manager</div>' : '<div class="mt-2 text-[11px] text-slate-400">Klik untuk tinjau & setujui di Approval Gate</div>'}
            </div>
          `;
        }

        const pic = t.stakeholder_name
          ? `${escapeHtml(t.stakeholder_name)} (${escapeHtml(t.stakeholder_role || t.stakeholder_category)})`
          : 'Belum ditentukan';
        const incidentBlock = t.latest_incident
          ? `<div class="mt-1.5 pt-1.5 border-t border-slate-700 text-rose-300">Kendala: ${escapeHtml(t.latest_incident.reason_summary)} (+${escapeHtml(t.latest_incident.delay_days)}h)</div>`
          : '';
        const impactTag = meta.isImpacted
          ? '<span class="inline-block px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 text-[10px] font-semibold ml-1">Terdampak Domino</span>'
          : '';
        const cpmLine = t.is_critical
          ? '<div class="text-rose-300 font-semibold">Jalur Kritis (Float 0 hari)</div>'
          : `<div class="text-slate-300">Kelonggaran (Float): +${escapeHtml(t.total_float_days ?? 0)} hari</div>`;

        return `
          <div class="p-3 min-w-[240px] text-xs">
            <div class="font-bold text-white mb-1">${escapeHtml(t.title)} ${impactTag}</div>
            <div class="text-slate-200">Jadwal: ${escapeHtml(t.start_date)} s.d. ${escapeHtml(t.end_date)} (${escapeHtml(t.duration_days)} hari)</div>
            <div class="text-slate-200">Status: <strong class="text-white">${escapeHtml(t.status)}</strong> • Progres: <strong class="text-white">${escapeHtml(t.progress_pct)}%</strong></div>
            ${cpmLine}
            <div class="text-slate-200">PIC: ${pic}</div>
            ${incidentBlock}
            ${readonly ? '' : '<div class="mt-2 text-[11px] text-sky-300">Klik bar untuk edit detail fase</div>'}
          </div>
        `;
      },
    });
  }

  function changeViewMode(mode) {
    if (ganttInstance && typeof ganttInstance.change_view_mode === 'function') {
      ganttInstance.change_view_mode(mode);
    }
  }

  global.Civil2PMGantt = {
    renderGantt,
    changeViewMode,
    computeImpactedTaskIds,
  };
})(window);
