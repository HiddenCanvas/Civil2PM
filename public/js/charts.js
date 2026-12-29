(function initChartsModule(global) {
  const chartRegistry = new Map();

  function renderStatusDonut(containerSelector, metrics) {
    const el = document.querySelector(containerSelector);
    if (!el || typeof global.ApexCharts !== 'function') return;

    const series = [
      Number(metrics?.completed_count || 0),
      Number(metrics?.in_progress_count || 0),
      Number(metrics?.delayed_count || 0),
      Number(metrics?.not_started_count || 0),
    ];

    const total = series.reduce((a, b) => a + b, 0);
    const overallPct = Number(metrics?.overall_progress_pct || 0).toFixed(1);

    const existing = chartRegistry.get(containerSelector);
    if (existing) {
      existing.destroy();
      chartRegistry.delete(containerSelector);
    }

    el.innerHTML = '';

    if (total === 0) {
      el.innerHTML =
        '<div class="h-44 flex items-center justify-center text-xs text-slate-400">Belum ada data fase</div>';
      return;
    }

    const options = {
      chart: {
        type: 'donut',
        height: 205,
        fontFamily: 'Plus Jakarta Sans, sans-serif',
        animations: { speed: 350 },
      },
      series,
      labels: ['Selesai', 'Berjalan', 'Terlambat', 'Belum Mulai'],
      colors: ['#0f766e', '#0f4c81', '#b91c1c', '#cbd5e1'],
      stroke: { width: 2, colors: ['#ffffff'] },
      dataLabels: { enabled: false },
      legend: {
        position: 'bottom',
        fontSize: '11px',
        labels: { colors: '#334155' },
        markers: { width: 8, height: 8, radius: 2 },
        itemMargin: { horizontal: 8, vertical: 2 },
      },
      plotOptions: {
        pie: {
          donut: {
            size: '68%',
            labels: {
              show: true,
              name: { show: true, fontSize: '11px', color: '#64748b' },
              value: {
                show: true,
                fontSize: '18px',
                fontWeight: 800,
                color: '#0f172a',
              },
              total: {
                show: true,
                label: 'Progres',
                fontSize: '11px',
                color: '#64748b',
                formatter: () => `${overallPct}%`,
              },
            },
          },
        },
      },
      tooltip: {
        y: {
          formatter: (val) => `${val} fase`,
        },
      },
    };

    const chart = new global.ApexCharts(el, options);
    chart.render();
    chartRegistry.set(containerSelector, chart);
  }

  global.Civil2PMCharts = {
    renderStatusDonut,
  };
})(window);
