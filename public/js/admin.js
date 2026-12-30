(function initAdminPortal(global) {
  function formatTimestamp(iso) {
    if (!iso) return '-';
    try {
      return new Date(iso).toLocaleString('id-ID', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
      });
    } catch {
      return iso;
    }
  }

  global.civil2pmAdmin = function civil2pmAdmin() {
    return {
      activeTab: 'users', // 'users' | 'projects'
      loading: true,
      busyAction: '',
      currentUser: null,
      users: [],
      projects: [],
      summary: {
        total_users: 0,
        active_users: 0,
        inactive_users: 0,
        admin_count: 0,
        pm_count: 0,
        supervisor_count: 0,
        owner_count: 0,
        contractor_count: 0,
      },
      toasts: [],

      filters: {
        search: '',
        role: 'ALL',
        status: 'ALL',
      },

      modalOpen: false,
      modalMode: 'create', // 'create' | 'edit'
      form: {
        id: null,
        full_name: '',
        company_name: '',
        email: '',
        role: 'PM',
        is_active: true,
        password: '',
        new_password: '',
      },

      formatTimestamp,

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
          if (meRes.data.user.role !== 'ADMIN') {
            global.location.replace(meRes.data.user.home_path || '/workspace');
            return;
          }
          this.currentUser = meRes.data.user;
          await Promise.all([this.loadUsers(), this.loadProjects()]);
        } catch (err) {
          this.handleApiError(err, 'Gagal memuat panel admin');
        } finally {
          this.loading = false;
        }
      },

      async loadProjects() {
        try {
          const res = await global.Civil2PMApi.adminListProjects();
          this.projects = res.data || [];
        } catch (err) {
          this.handleApiError(err, 'Gagal memuat ringkasan proyek');
        }
      },

      async loadUsers() {
        try {
          const res = await global.Civil2PMApi.adminListUsers(this.filters);
          this.users = res.data || [];
          if (res.meta?.summary) {
            this.summary = res.meta.summary;
          }
        } catch (err) {
          this.handleApiError(err, 'Gagal memuat daftar akun');
        }
      },

      openCreateModal() {
        this.modalMode = 'create';
        this.form = {
          id: null,
          full_name: '',
          company_name: '',
          email: '',
          role: 'PM',
          is_active: true,
          password: '',
          new_password: '',
        };
        this.modalOpen = true;
      },

      openEditModal(user) {
        this.modalMode = 'edit';
        this.form = {
          id: user.id,
          full_name: user.full_name,
          company_name: user.company_name || '',
          email: user.email,
          role: user.role,
          is_active: Boolean(user.is_active),
          password: '',
          new_password: '',
        };
        this.modalOpen = true;
      },

      async submitUserModal() {
        this.busyAction = 'save-user';
        try {
          if (this.modalMode === 'create') {
            await global.Civil2PMApi.adminCreateUser({
              full_name: this.form.full_name.trim(),
              company_name: this.form.company_name.trim() || null,
              email: this.form.email.trim(),
              role: this.form.role,
              is_active: Boolean(this.form.is_active),
              password: this.form.password,
            });
            this.notify('success', `Akun "${this.form.email.trim()}" berhasil dibuat.`);
          } else {
            const payload = {
              full_name: this.form.full_name.trim(),
              company_name: this.form.company_name.trim() || null,
              email: this.form.email.trim(),
              role: this.form.role,
              is_active: Boolean(this.form.is_active),
            };
            if (this.form.new_password && this.form.new_password.trim()) {
              payload.new_password = this.form.new_password;
            }
            const res = await global.Civil2PMApi.adminUpdateUser(this.form.id, payload);
            const rev = Number(res.data?.revoked_sessions || 0);
            this.notify(
              'success',
              rev > 0
                ? `Akun "${this.form.email.trim()}" diperbarui (${rev} sesi aktif dicabut otomatis).`
                : `Perubahan akun "${this.form.email.trim()}" berhasil disimpan.`
            );
          }

          this.modalOpen = false;
          await this.loadUsers();
        } catch (err) {
          this.handleApiError(err);
        } finally {
          this.busyAction = '';
        }
      },

      async quickChangeRole(user, nextRole) {
        if (!nextRole || nextRole === user.role) return;
        this.busyAction = `role-${user.id}`;
        try {
          await global.Civil2PMApi.adminUpdateUser(user.id, { role: nextRole });
          this.notify('success', `Role ${user.full_name} diubah menjadi ${nextRole}.`);
          await this.loadUsers();
        } catch (err) {
          this.handleApiError(err);
          await this.loadUsers();
        } finally {
          this.busyAction = '';
        }
      },

      async toggleActiveStatus(user) {
        const nextActive = !user.is_active;
        const actionLabel = nextActive ? 'mengaktifkan kembali' : 'menonaktifkan';
        if (!global.confirm(`Yakin ingin ${actionLabel} akun "${user.full_name}" (${user.email})?`)) {
          return;
        }
        this.busyAction = `status-${user.id}`;
        try {
          const res = await global.Civil2PMApi.adminUpdateUser(user.id, { is_active: nextActive });
          const rev = Number(res.data?.revoked_sessions || 0);
          this.notify(
            'success',
            nextActive
              ? `Akun ${user.full_name} kembali diaktifkan.`
              : `Akun ${user.full_name} dinonaktifkan${rev > 0 ? ` (${rev} sesi langsung dicabut)` : ''}.`
          );
          await this.loadUsers();
        } catch (err) {
          this.handleApiError(err);
        } finally {
          this.busyAction = '';
        }
      },

      async deleteUserById(user) {
        if (
          !global.confirm(
            `Hapus akun "${user.full_name}" (${user.email}) secara permanen? Seluruh proyek yang dimiliki akun ini juga akan terhapus.`
          )
        ) {
          return;
        }
        this.busyAction = `del-${user.id}`;
        try {
          await global.Civil2PMApi.adminDeleteUser(user.id);
          this.notify('success', `Akun "${user.email}" berhasil dihapus permanen.`);
          await this.loadUsers();
        } catch (err) {
          this.handleApiError(err);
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
