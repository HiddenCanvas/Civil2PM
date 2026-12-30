(function initOwnerApp(global) {
  function extractShareToken() {
    const queryToken = new URLSearchParams(global.location.search).get('token');
    if (queryToken) return queryToken.trim();

    const parts = global.location.pathname.split('/').filter(Boolean);
    if (parts[0] === 'owner' && parts[1]) {
      return decodeURIComponent(parts[1]);
    }
    return '';
  }

  function renderSafeMarkdown(markdownText) {
    if (!markdownText) return '<p class="text-slate-400">Belum ada ringkasan status eksekutif.</p>';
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

  global.civil2pmOwner = function civil2pmOwner() {
    return {
      loading: true,
      errorMessage: '',
      data: null,

      async init() {
        const token = extractShareToken();
        if (!token) {
          this.errorMessage = 'Token tautan pemantauan owner tidak ditemukan pada URL.';
          this.loading = false;
          return;
        }

        try {
          const res = await global.Civil2PMApi.getPublicOwner(token);
          this.data = res.data;
          this.$nextTick(() => {
            global.Civil2PMCharts.renderStatusDonut('#owner-donut-chart', this.data.metrics);
          });
        } catch (err) {
          this.errorMessage = err.message || 'Gagal memuat laporan proyek.';
        } finally {
          this.loading = false;
        }
      },

      renderSafeMarkdown,

      printReport() {
        global.print();
      },

      formatTimestamp(iso) {
        if (!iso) return '-';
        try {
          return new Date(iso).toLocaleString('id-ID', {
            day: '2-digit',
            month: 'short',
            year: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
          });
        } catch {
          return iso;
        }
      },
    };
  };
})(window);
