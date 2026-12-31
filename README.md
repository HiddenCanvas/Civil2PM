# Civil2PM Agent

**Sistem Koordinasi Jadwal Konstruksi Proaktif Berbasis AI Agent dengan Contract-Safe Human-in-the-Loop**

> Dikembangkan untuk kompetisi **Tech League 2026 — Cabang Software Development** (Google Developer Group on Campus IPB University) dengan tema *"Agentic Era: Human-AI Collaboration in the Digital Economy"*.

**Civil2PM Agent** adalah aplikasi web manajemen & koordinasi jadwal proyek konstruksi untuk developer perumahan skala menengah, kontraktor renovasi, proyek ruko/komersial, dan jasa interior (*fit-out*). Berbeda dari spreadsheet pasif atau chatbot tanya-jawab biasa, Civil2PM Agent memadukan **Single-Agent Cloud LLM API** (Gemini API + failover otomatis Groq API) dengan **Deterministic Dependency Engine (Hybrid Neuro-Symbolic)** serta gerbang persetujuan **Contract-Safe Human-in-the-Loop (HITL)**.

---

## 1. Key Features

### Fitur Inti & Keamanan Produksi
1. **Multi-Role Authentication & Tenant Isolation (`/login`, `/register`):** Mendukung **4 peran pengguna dengan portal khusus** (`PM`, `SUPERVISOR` Pengawas Lapangan, `OWNER` Pemilik Proyek, `CONTRACTOR` Subkontraktor) berbasis `scrypt` password hashing, sesi cookie `HttpOnly` + `SameSite=Lax` di PostgreSQL (`users`, `user_sessions`, `project_members`, `rate_limits`), proteksi anti-CSRF (`Origin`/`Referer` check), isolasi proyek & data per peran (anti-IDOR), serta Row-Level Security (RLS) aktif pada seluruh 17 tabel PostgreSQL.
2. **Smart Project Initiation (Multi-Tipe + AI WBS Generator):** Mendukung tipe proyek `PERUMAHAN`, `RENOVASI`, `RUKO`, dan `INTERIOR`. Agen AI memecah spesifikasi proyek menjadi fase kerja berantai memakai `temp_key` (slug, bukan UUID karangan LLM), lalu backend memvalidasi DAG dan menghitung tanggal secara deterministik dalam 1 transaksi PostgreSQL.
3. **Dashboard Terklasifikasi 5 Tab:** Layar kerja PM dibagi rapi menjadi `Ringkasan`, `Jadwal`, `Persetujuan`, `Tim & Kanal`, dan `Laporan & Log` agar tidak membanjiri 1 halaman, lengkap dengan metrik keputusan nyata dan grafik status ApexCharts.
4. **Perintah AI Proyek Terpadu (Teks & Input Suara `id-ID`), Slippage Scanner & Cost-Overrun Alert:** PM cukup mengetik atau berbicara bahasa alami di 1 kotak perintah (`POST /api/agent/projects/:id/command`) → AI memilih rencana aksi via `plan_pm_command` untuk langsung mengubah jadwal/WBS + *auto-cascade* fase turunan, mengubah biaya/target/parameter proyek, menambah/memperbarui kontak tim, membuat laporan eksekutif, atau merutekan kendala keterlambatan melalui `cascadeEngine` (Kahn's DAG) ke *Approval Gate*.
5. **Autonomous Internal Alert:** Saat keterlambatan terdeteksi dan toggle `auto_internal_alert` aktif, agen langsung mengirim pengingat ke pengawas/tim internal melalui Telegram Bot API (dan opsional Discord Webhook).
6. **Contract-Safe Approval Gate (Human-in-the-Loop):** Revisi jadwal resmi (`SCHEDULE_RESYNC`) dan draf email ke kontraktor/pemasok eksternal (`EXTERNAL_EMAIL`) ditahan di antrean persetujuan dalam tampilan **Before vs. After** yang dapat diedit. Saat jadwal diubah lewat `EDITED_APPROVED`, draf email eksternal yang masih `PENDING` pada run yang sama otomatis disinkronkan ke tanggal baru. Eksekusi dilindungi klaim atomik `PENDING/FAILED → EXECUTING` (dengan pemulihan otomatis lock macet > 2 menit) dan pengiriman email berjalan di luar transaksi DB.
7. **Riwayat Insiden & Agent Execution Trace:** Panel kronologis riwayat kendala/risiko biaya beserta log tool calling (sudah melalui redaksi kontak/secret) dengan paginasi keyset.
8. **One-Click Status Report & Public Owner Link:** Satu klik menghasilkan ringkasan eksekutif Markdown (AI Agent + fallback template deterministik) yang langsung tersinkron ke halaman **Public Owner Link** (`/owner/:shareToken`, tanpa login, tanpa membocorkan email maupun Telegram Chat ID).

### 4 Titik Kustomisasi & 5 Pola Interaktivitas UI/UX
- **Timeline Frappe Gantt + Ghost Bar (`.bar-ghost`):** Menampilkan bayangan jadwal usulan transparan bergaris putus-putus sebelum disetujui, serta **Dependency Highlighting** otomatis pada seluruh fase turunan terdampak.
- **1-Klik View Switcher:** Berpindah cepat antara Mode Timeline (Gantt) dan Mode Tabel (Inline Quick-Edit + Optimistic Locking `version` + opsi `auto_cascade`), dilengkapi **Slide-Over Drawer** saat mengklik bar tugas.
- **Interactive Cost Recalculation:** Saat PM mengedit hari pergeseran di kartu Approval Gate (misalnya menekan +4 hari menjadi +2 hari lewat lembur), dampak biaya dan penghematan terhitung ulang *real-time*.
- **AI Re-Adjust Instruksi Cepat:** Kolom perintah singkat di atas jadwal (`update_project_wbs`) dengan validasi siklus DAG penuh.
- **Pengaturan Parameter & Kontak:** Pengelolaan biaya operasional harian, toggle otonomi internal, rotasi `public_share_token`, dan CRUD stakeholder.

---

## 2. Tech Stack & System Architecture

| Komponen | Teknologi | Peran |
| :--- | :--- | :--- |
| **Backend & Orchestrator** | Node.js (ESM), Express.js, Zod, Helmet, DB-backed Rate Limiter | REST API terpadu, autentikasi sesi cookie `HttpOnly`, anti-CSRF, engine deterministik, adapter LLM, static serving `public/` |
| **Database** | PostgreSQL 15+ (Supabase / Neon Transaction Pooler) | 18 tabel (**13 tabel domain inti 3NF** + 5 tabel auth/RBAC/sistem: `users`, `user_sessions`, `project_members`, `contractor_acknowledgments`, `rate_limits`), **RLS aktif** di semua tabel, 6 fungsi trigger integritas, dan 2 SQL Views (`v_tasks_schedule`, `v_incident_impacts`) |
| **AI Brain (LLM)** | Gemini API (`gemini-3.1-flash-lite`) + failover Groq API (`openai/gpt-oss-120b`) | Tool calling (7 provider-agnostic JSON Schema) + Template Fallback untuk laporan |
| **Frontend & Visual** | HTML5, Tailwind CSS, Alpine.js, Frappe Gantt, ApexCharts, Marked, DOMPurify | Dashboard workspace responsif, Ghost Bar, donut chart, dan sanitasi XSS |
| **External Channels** | Telegram Bot API, Discord Webhook (opsional), Resend API / Nodemailer SMTP | Pengingat internal otonom & email eksternal pasca-Approval Gate |
| **Dual-Mode Hosting** | **Vercel Serverless** (`api/index.js`) & lokal/Render (`src/server.js`) | Deploy ringan serverless (`DB_POOL_MAX=2`) atau persistent server (`DB_POOL_MAX=5`) |

```text
[Browser: Tailwind + Alpine.js + Frappe Gantt (.bar-ghost) + ApexCharts + DOMPurify]
        |  (1 repositori terpadu, cookie sesi HttpOnly, REST JSON seragam)
        v
[Express.js: trust proxy -> Helmet CSP -> DB Rate Limit -> CSRF & Auth -> Zod Validator]
        |
        +--> [Services: Auth / Project / Task / Stakeholder / PublicOwner / Demo]
        +--> [Deterministic Cascade Engine]  (UTC inclusive math, Kahn's DAG, slack/float)
        +--> [LLM Agent Orchestrator]
        |       +--> llmAdapter (Gemini API --failover--> Groq API, AbortSignal.timeout)
        |       +--> 7 Provider-Agnostic Tools + Zod Guardrail (src/tools/)
        |       +--> External Channels (Telegram/Discord, Resend/SMTP)
        +--> [Approval Gate Service]         (Klaim atomik PENDING/FAILED -> EXECUTING)
        |
        v
[PostgreSQL 15+ via globalThis.__civil2pmPool (Transaction Pooler)]
```

---

## 3. System Prerequisites

- **Node.js** `>= 20.0.0` (direkomendasikan Node.js 22 LTS) dan **npm** `>= 10`
- **PostgreSQL 15+** (disarankan free tier **Supabase** atau **Neon** menggunakan **Transaction Pooler URL** port `6543`)
- Minimal salah satu **API Key LLM gratis**: **Gemini API** (Google AI Studio) atau **Groq API** (disarankan keduanya agar failover aktif)
- Opsional (untuk demo notifikasi & email sungguhan): **Telegram Bot Token** (`@BotFather`) dan **Resend API Key** (atau Gmail App Password SMTP)

---

## 4. Environment Variables

Salin [`.env.example`](.env.example) menjadi `.env` (jangan pernah meng-commit `.env`). Panduan pengisian lengkap juga tersedia di [`SETUP_CHECKLIST.md`](SETUP_CHECKLIST.md).

| Variabel | Wajib | Default | Keterangan |
| :--- | :---: | :--- | :--- |
| `DATABASE_URL` | Ya | — | URI PostgreSQL 15+ Transaction Pooler (port `6543`) |
| `PORT` | Tidak | `3000` | Port server lokal / Render |
| `NODE_ENV` | Tidak | `development` | `development` \| `production` \| `test` |
| `DEMO_MODE` | Tidak | `true` | Mengaktifkan endpoint & tombol `POST /api/demo/reset` |
| `APP_BASE_URL` | Tidak | `http://localhost:3000` | URL dasar untuk membentuk Public Owner Link |
| `DB_POOL_MAX` | Tidak | `2` (Vercel) / `5` (Lokal) | Ukuran pool koneksi `pg.Pool` |
| `GEMINI_API_KEY` | AI | — | API key Google AI Studio (utama) |
| `GEMINI_MODEL` | Tidak | `gemini-3.1-flash-lite` | Model Gemini yang dipakai |
| `GROQ_API_KEY` | Failover AI | — | API key Groq Console (failover otomatis) |
| `GROQ_MODEL` | Tidak | `openai/gpt-oss-120b` | Model Groq yang dipakai |
| `TELEGRAM_BOT_TOKEN` | Opsional | — | Token bot Telegram untuk Autonomous Internal Alert |
| `TELEGRAM_DEFAULT_CHAT_ID` | Opsional | — | Chat/Group ID tujuan notifikasi pengawas demo |
| `DISCORD_WEBHOOK_URL` | Opsional | — | Webhook channel Discord tambahan |
| `MAIL_PROVIDER` | Tidak | `resend` | `resend` \| `smtp` |
| `RESEND_API_KEY` | Opsional | — | API key Resend untuk pengiriman email pasca-approval |
| `MAIL_FROM` | Tidak | `Civil2PM Demo <onboarding@resend.dev>` | Identitas pengirim email |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` | Opsional | `smtp.gmail.com` / `465` | Hanya diperlukan jika `MAIL_PROVIDER=smtp` |

---

## 5. Getting Started

### Menjalankan di Lokal

```bash
# 1. Clone repositori
git clone https://github.com/HiddenCanvas/Civil2PM.git
cd Civil2PM

# 2. Instal dependensi
npm install

# 3. Buat file environment lokal & isi DATABASE_URL (serta API key AI/notifikasi)
cp .env.example .env
# (Di Windows PowerShell: Copy-Item .env.example .env)

# 4. Jalankan migrasi 16 tabel (13 inti 3NF + 3 auth/sistem) + RLS + trigger + views + seed demo
npm run db:setup

# 5. Jalankan unit & contract tests
npm test

# 6. Jalankan aplikasi lokal
npm start
```

Buka di browser:
- **Halaman Masuk:** `http://localhost:3000/login` (mendukung tombol 1-klik **Masuk dengan Akun Demo**)
- **Daftar Akun PM Baru:** `http://localhost:3000/register`
- **Workspace PM (setelah login):** `http://localhost:3000`
- **Public Owner Link (tanpa login):** `http://localhost:3000/owner/melati-residence-demo-2026`
- **Health Check API:** `http://localhost:3000/api/health`

### Deploy ke Vercel (Free / Hobby)

1. Impor repositori GitHub `HiddenCanvas/Civil2PM` di Dashboard Vercel.
2. Biarkan konfigurasi build default (file [`vercel.json`](vercel.json) dan [`api/index.js`](api/index.js) sudah siap untuk Serverless Function + static `public/`).
3. Tambahkan seluruh Environment Variables pada menu **Settings → Environment Variables** (pastikan `DATABASE_URL` memakai **Transaction Pooler port 6543**, `DB_POOL_MAX=2`, dan `APP_BASE_URL` diisi domain produksi Vercel-mu).
4. Klik **Deploy**, lalu verifikasi `GET https://<domain-kamu>.vercel.app/api/health`.

---

## 6. Usage Example

### Alur Demo End-to-End (*Klaster Melati Residence*)
1. Buka **Workspace PM** — proyek contoh **Klaster Melati Residence (5 Unit Tipe 45/90)** sudah tampil dengan 5 fase berantai (*Galian → Pondasi → Pasang Bata → Rangka Atap → Finishing*).
2. Ketik kendala bahasa alami pada panel **Lapor Kendala Lapangan**:
   > *"Hujan deras 3 hari di Blok A, pekerjaan pondasi mundur 4 hari"*
3. Klik **Pindai Dampak**:
   - Agen AI mengekstrak maksud kendala (`extract_slippage_intent`), `cascadeEngine` menghitung efek domino (+4 hari untuk 4 fase, estimasi biaya **Rp 6.000.000**).
   - **Ghost Bar** (garis putus-putus) muncul di Frappe Gantt dan fase turunan menyala otomatis.
   - Pengingat internal dikirim otonom ke Telegram pengawas (`send_internal_reminder`).
   - Usulan revisi jadwal (`SCHEDULE_RESYNC`) dan draf email ke **CV Karya Bata** & **PT Atap Baja Nusantara** (`EXTERNAL_EMAIL`) tertahan di **Approval Gate**.
4. Pada **Approval Gate**, PM dapat langsung klik **Approve** atau mengurangi pergeseran dari `4` menjadi `2` hari (biaya langsung terhitung ulang menjadi **Rp 3.000.000**), lalu klik **Simpan Edit & Approve** serta **Approve & Kirim Email**.
5. Inspeksi panel **Agent Execution Trace** (klik **JSON ▼**) untuk melihat bukti pemanggilan tool asli tanpa kebocoran data sensitif.
6. Klik **Buat Laporan (1 Klik)** lalu buka **Owner Link ↗** untuk melihat ringkasan eksekutif read-only tanpa login.

### Contoh Pemanggilan REST API (dengan Session Cookie)

```bash
# 0. Login menggunakan akun demo & simpan cookie sesi
curl -c cookies.txt -X POST http://localhost:3000/api/auth/demo-login

# 1. Ambil workspace agregat proyek demo
curl -b cookies.txt http://localhost:3000/api/projects/11111111-1111-4111-8111-111111111101/workspace

# 2. Laporkan kendala bahasa alami ke AI Agent
curl -b cookies.txt -X POST http://localhost:3000/api/agent/projects/11111111-1111-4111-8111-111111111101/report-incident \
  -H "Content-Type: application/json" \
  -d '{"raw_text":"Hujan deras 3 hari di Blok A, pekerjaan pondasi mundur 4 hari"}'

# 3. Buat laporan status eksekutif (AI + Fallback deterministik)
curl -b cookies.txt -X POST http://localhost:3000/api/agent/projects/11111111-1111-4111-8111-111111111101/generate-report

# 4. Reset data demo milik akun aktif kembali ke kondisi awal (hanya saat DEMO_MODE=true)
curl -b cookies.txt -X POST http://localhost:3000/api/demo/reset
```

---

## 7. Demo Credentials & Live Access

- **Autentikasi Multi-Role (Portal Khusus per Peran):**
  - **Halaman Login Standar:** `/` atau `/login` (email & kata sandi tanpa pilih role — otomatis diarahkan ke portal sesuai peran akun)
  - **Halaman Akun Demo Khusus:** `/demo` (menampilkan seluruh **5 akun demo siap klik** saat `DEMO_MODE=true`)
  - **Registrasi Akun Baru:** `/register` (otomatis membuat akun standar Project Manager tanpa pilihan role; peran tim lain dikelola oleh Admin di `/portal/admin` atau PM di tab **Tim & Kanal**)
  - **5 Akun Demo Bawaan** *(Password semua akun demo: **`Civil2PM2026!`**)*:

| Peran | Nama | Email | Password | Portal & Hak Akses |
| :--- | :--- | :--- | :--- | :--- |
| **Project Manager (`PM`)** | Demo Project Manager | `demo.pm@civil2pm.app` | `Civil2PM2026!` | `/workspace` — Kontrol penuh jadwal, AI WBS, AI Re-Adjust, Approval Gate, & kelola anggota |
| **Pengawas Lapangan (`SUPERVISOR`)** | Budi Santoso | `pengawas@civil2pm.app` | `Civil2PM2026!` | `/portal/supervisor` — Lapor kendala lapangan ke AI Agent & update progres harian |
| **Pemilik Proyek (`OWNER`)** | Hendra Wijaya | `owner@civil2pm.app` | `Civil2PM2026!` | `/portal/owner` — Pantau progres, timeline read-only, risiko biaya & laporan eksekutif |
| **Subkontraktor (`CONTRACTOR`)** | CV Karya Bata | `subkon@civil2pm.app` | `Civil2PM2026!` | `/portal/contractor` — Lihat khusus fase tugas miliknya & surat penyesuaian resmi dari PM |
| **Administrator (`ADMIN`)** | Administrator Sistem | `admin@civil2pm.app` | `Civil2PM2026!` | `/portal/admin` — CRUD akun pengguna global (buat, edit, ubah role, reset password, aktif/nonaktif, hapus) |

- **Data Demo Sintetis Bawaan:**
  - **Proyek:** *Klaster Melati Residence* (`11111111-1111-4111-8111-111111111101`)
  - **Public Owner Link (tanpa login, cocok untuk QR Code Poster):** `/owner/melati-residence-demo-2026`
  - **Pemulihan Cepat:** Login sebagai PM → klik tombol **Reset Demo** di halaman Ringkasan (otomatis menautkan kembali keempat akun demo).
- **Live Deployment URL:** `https://civil2-pm.vercel.app`

---

## 8. Project Structure

```text
├── api/index.js              # Entry point Vercel Serverless Function
├── public/                   # Frontend statis (index.html, login.html, register.html, portal-*.html, owner.html, css/, js/)
├── scripts/db-setup.js       # Utilitas eksekusi schema, auth/RBAC/RLS hardening & seed PostgreSQL
├── sql/
│   ├── 001_schema.sql        # 13 tabel inti 3NF, 6 trigger integritas, 20 indeks, 2 SQL Views
│   ├── 002_seed_demo.sql     # Data demo sintetis Klaster Melati Residence + tautan 4 peran demo
│   ├── 003_auth_and_hardening.sql # Tabel users, user_sessions, rate_limits, owner_user_id & RLS
│   ├── 004_rbac_multi_role.sql    # Tabel project_members, 4 role pengguna & 4 akun demo
│   ├── 005_global_user_management.sql # Status aktif/nonaktif user global & akun Admin sistem
│   └── 006_contractor_acknowledgments.sql # Konfirmasi dua arah subkontraktor pasca-approval PM
├── src/
│   ├── app.js                # Perakitan Express (export default app, tanpa app.listen)
│   ├── server.js             # Entry point lokal / Render + graceful shutdown
│   ├── config/               # env.js (Zod fail-fast), db.js (cached pg.Pool)
│   ├── middleware/           # auth.js (session + RBAC + anti-CSRF), validate.js, rateLimiter.js (DB-backed), errorHandler.js
│   ├── routes/               # auth, project, agent, public, demo, health
│   ├── controllers/          # Controller tipis tanpa logika bisnis/SQL
│   ├── services/             # auth, cascadeEngine, llmAdapter, orchestrator, approval, notification, report, CRUD
│   ├── tools/                # 7 provider-agnostic JSON schemas, Zod guardrails & handlers
│   └── utils/                # password.js (scrypt), dateUtc.js, redact.js, apiResponse.js
├── tests/                    # Unit, security & HTTP contract tests (node:test)
├── SETUP_CHECKLIST.md        # Panduan placeholder, .env, DB & Vercel Env Vars
└── vercel.json               # Konfigurasi routing & serverless function Vercel
```

---

## 9. License & Acknowledgments

- **Lisensi:** Proyek ini dirilis di bawah lisensi [MIT License](LICENSE).
- **Acknowledgments & Pustaka Open-Source:**
  - Disusun untuk **Tech League 2026** — GDG on Campus IPB University.
  - Menggunakan pustaka open-source: [Express.js](https://expressjs.com/), [node-postgres (`pg`)](https://node-postgres.com/), [Zod](https://zod.dev/), [Helmet](https://helmetjs.github.io/), [express-rate-limit](https://github.com/express-rate-limit/express-rate-limit), [Nodemailer](https://nodemailer.com/), [Tailwind CSS](https://tailwindcss.com/), [Alpine.js](https://alpinejs.dev/), [Frappe Gantt](https://github.com/frappe/gantt), [ApexCharts](https://apexcharts.com/), [Marked](https://marked.js.org/), dan [DOMPurify](https://github.com/cure53/DOMPurify).
