# Checklist Placeholder, `.env`, Database & Deploy — Civil2PM Agent

File ini menyimpan seluruh daftar placeholder dan langkah pengaturan yang perlu kamu isi sendiri (JANGAN pernah meng-commit `.env` berisi API key atau password asli ke GitHub).

---

## 1. Buat File `.env` Lokal

Di folder root proyek (`d:\S1- Universitas jember\Lomba\civil2pm`), jalankan di PowerShell:

```powershell
Copy-Item .env.example .env
```

Lalu buka `.env` dan isi placeholder berikut sesuai kebutuhan:

| Variabel di `.env` | Prioritas | Nilai / Cara Mendapatkan |
| :--- | :--- | :--- |
| `DATABASE_URL` | **WAJIB** | URI **Supabase Transaction Pooler (port `6543`)** milikmu (`postgresql://postgres.<project-id>:<password>@aws-...pooler.supabase.com:6543/postgres`). *Disarankan reset password DB sebelum demo final.* |
| `PORT` | Default OK | Biarkan `3000` untuk lokal. |
| `NODE_ENV` | Default OK | `development` di lokal, `production` di Vercel. |
| `DEMO_MODE` | Default OK | `true` agar tombol **Reset Demo** aktif untuk juri & latihan demo. |
| `APP_BASE_URL` | Ganti saat deploy | Lokal: `http://localhost:3000`. Saat deploy Vercel: ganti ke URL produksi Vercel-mu (mis. `https://civil2pm.vercel.app`). |
| `DB_POOL_MAX` | Default OK | Lokal: `5`. Di Vercel: set `2` (atau kosongkan agar otomatis `2` saat `VERCEL=1`). |
| `GEMINI_API_KEY` | **WAJIB untuk AI** | Ambil gratis di Google AI Studio (`https://aistudio.google.com/apikey`). |
| `GEMINI_MODEL` | Default OK | `gemini-3.1-flash-lite` |
| `GROQ_API_KEY` | **Sangat disarankan (Failover)** | Ambil gratis di Groq Console (`https://console.groq.com/keys`). Jika salah satu dari Gemini/Groq diisi, fitur AI sudah bisa jalan; jika keduanya diisi, failover otomatis aktif! |
| `GROQ_MODEL` | Default OK | `openai/gpt-oss-120b` |
| `TELEGRAM_BOT_TOKEN` | Opsional → wajib saat demo alert Telegram | Buat bot gratis di Telegram melalui `@BotFather` (`/newbot`), lalu salin token-nya. |
| `TELEGRAM_DEFAULT_CHAT_ID` | Opsional → wajib saat demo alert Telegram | Chat dulu bot yang kamu buat (klik Start), lalu cek Chat ID akun/grupmu via `@userinfobot`. Placeholder demo `DEMO_BUDI_TELEGRAM_ID` otomatis diarahkan ke ID ini. |
| `DISCORD_WEBHOOK_URL` | Opsional | Kosongkan jika hanya memakai Telegram. Jika ingin notif masuk Discord juga, tempel Webhook URL channel Discord. |
| `MAIL_PROVIDER` | Default OK | `resend` (default gratis ~3.000 email/bulan) atau `smtp` (alternatif Gmail). |
| `RESEND_API_KEY` | Opsional → wajib saat demo kirim email | Daftar gratis di `https://resend.com` → **API Keys** → Create API Key. |
| `MAIL_FROM` | Default OK | Biarkan `Civil2PM Demo <onboarding@resend.dev>` jika memakai Resend Free Tier tanpa domain sendiri. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` | Opsional (hanya jika `MAIL_PROVIDER=smtp`) | Untuk Gmail: `SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=465`, `SMTP_USER=emailmu@gmail.com`, `SMTP_PASS=<16 digit App Password Google>`. |

---

## 2. Inisialisasi Database (17 Tabel + RBAC + RLS) & Data Demo ke Supabase

Setelah `DATABASE_URL` diisi di `.env`, jalankan 1 perintah ini di PowerShell:

```powershell
npm run db:setup
```

Output yang diharapkan:
```text
[db-setup] Verifikasi DB: { table_count: 17, view_count: 2, total_users: 5, total_members: 4, demo_projects: 1, total_tasks: 5 }
```

5 Akun Demo Multi-Role bawaan yang langsung aktif (Password semua akun: **`Civil2PM2026!`**):
- **Administrator Sistem (`ADMIN`):** `admin@civil2pm.app` → `/portal/admin` (CRUD akun global)
- **Project Manager (`PM`):** `demo.pm@civil2pm.app` → `/workspace`
- **Pengawas Lapangan (`SUPERVISOR`):** `pengawas@civil2pm.app` → `/portal/supervisor`
- **Pemilik Proyek (`OWNER`):** `owner@civil2pm.app` → `/portal/owner`
- **Subkontraktor (`CONTRACTOR`):** `subkon@civil2pm.app` → `/portal/contractor`
- **Halaman Akun Demo 1-Klik:** `/demo` (tautan tersedia dari halaman `/login` saat `DEMO_MODE=true`)
- **Daftar akun baru:** `/register` (otomatis akun standar `PM`; peran lain dapat diatur lewat `/portal/admin` atau oleh PM di tab **Tim & Kanal**)

---

## 3. Catatan Penting Saat Demo Live (Email & Telegram)

1. **Email Eksternal di Resend Free Tier (`onboarding@resend.dev`):**
   - Resend Free Tier tanpa custom domain **hanya mengizinkan pengiriman ke email yang sama dengan akun Resend-mu**.
   - Jadi sebelum demo klik **Approve & Kirim Email**, buka **Pengaturan & Kontak → Tab Stakeholder** di dashboard, klik **Edit** pada **CV Karya Bata**, lalu ganti `demo.karyabata@example.com` menjadi alamat email akun Resend-mu sendiri supaya email sungguhan langsung masuk ke kotak masukmu!
2. **Telegram Alert Otonom:**
   - Pastikan kamu sudah menekan `/start` minimal 1 kali ke bot Telegram yang kamu buat di `@BotFather`, agar bot diizinkan mengirim pesan ke `TELEGRAM_DEFAULT_CHAT_ID`.
3. **Jika Email/Telegram Belum Diisi Saat Uji Awal:**
   - Aplikasi **tidak akan crash**. Alert Telegram akan dicatat sebagai `SKIPPED_NOT_CONFIGURED` di Agent Execution Trace, dan jika klik Approve Email sebelum `RESEND_API_KEY` diisi, kartu akan masuk status `FAILED` beserta pesan error jelas tanpa menghapus draf (bisa langsung klik **Coba Kirim Ulang (Retry)** setelah key diisi).

---

## 4. Daftar Environment Variables untuk Vercel (Nanti Saat Deploy)

Saat mengimpor repo `https://github.com/HiddenCanvas/Civil2PM.git` ke Vercel → **Settings → Environment Variables**, tambahkan:

- `NODE_ENV` = `production`
- `DEMO_MODE` = `true`
- `APP_BASE_URL` = `https://<nama-domain-vercel-kamu>.vercel.app`
- `DATABASE_URL` = `<URI Supabase Transaction Pooler port 6543>`
- `DB_POOL_MAX` = `2`
- `GEMINI_API_KEY` = `<key asli>`
- `GEMINI_MODEL` = `gemini-3.1-flash-lite`
- `GROQ_API_KEY` = `<key asli>`
- `GROQ_MODEL` = `openai/gpt-oss-120b`
- `TELEGRAM_BOT_TOKEN` = `<token asli>`
- `TELEGRAM_DEFAULT_CHAT_ID` = `<chat id asli>`
- `MAIL_PROVIDER` = `resend`
- `RESEND_API_KEY` = `<key asli>`
- `MAIL_FROM` = `Civil2PM Demo <onboarding@resend.dev>`

---

## 5. Keamanan & Rotasi Kredensial Sebelum Penjurian Final

Sebelum mengumpulkan link aplikasi final ke panitia Tech League 2026, **segera rotasi** seluruh kredensial berikut apabila pernah dibagikan di chat atau tangkapan layar saat proses pengembangan, lalu perbarui nilainya di `.env` lokal dan Vercel Environment Variables:
1. Password database Supabase (`DATABASE_URL`)
2. `GEMINI_API_KEY` (Google AI Studio) & `GROQ_API_KEY` (Groq Console)
3. `TELEGRAM_BOT_TOKEN` (`@BotFather` → `/revoke`)
4. `RESEND_API_KEY` (Resend Dashboard)
