import nodemailer from 'nodemailer';
import { env } from '../config/env.js';
import { AppError } from '../utils/apiResponse.js';
import { isConfiguredSecret } from './llmAdapter.service.js';

function escapeHtml(str) {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function resolveTelegramChatId(rawChatId) {
  const defaultId = isConfiguredSecret(env.TELEGRAM_DEFAULT_CHAT_ID)
    ? env.TELEGRAM_DEFAULT_CHAT_ID
    : null;

  if (!rawChatId || /^DEMO_/i.test(rawChatId)) {
    return defaultId;
  }
  return rawChatId.trim();
}

async function sendTelegramMessage(chatId, text) {
  const url = `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: chatId,
      text,
      disable_web_page_preview: true,
    }),
    signal: AbortSignal.timeout(env.HTTP_TIMEOUT_MS),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) {
    throw new Error(`Telegram HTTP ${res.status}: ${data.description || 'gagal mengirim pesan'}`);
  }
  return { message_id: String(data.result?.message_id ?? '') };
}

async function sendDiscordWebhook(text) {
  const res = await fetch(env.DISCORD_WEBHOOK_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: 'Civil2PM Agent',
      content: text.slice(0, 1950),
    }),
    signal: AbortSignal.timeout(env.HTTP_TIMEOUT_MS),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Discord Webhook HTTP ${res.status}: ${errText.slice(0, 180)}`);
  }
  return { delivered: true };
}

/**
 * Pengiriman pengingat internal otonom (Zona Otonom) melalui Telegram Bot API
 * dan/atau Discord Webhook. Semua HTTP request memakai AbortSignal.timeout.
 */
export async function sendInternalAlert({
  recipients = [],
  messageText,
  projectName,
  urgencyLevel = 'MEDIUM',
}) {
  const hasTelegram = isConfiguredSecret(env.TELEGRAM_BOT_TOKEN);
  const hasDiscord = isConfiguredSecret(env.DISCORD_WEBHOOK_URL);

  const formattedMessage = [
    `[Civil2PM Alert • ${urgencyLevel}] ${projectName}`,
    '',
    messageText,
  ].join('\n');

  const results = [];
  let deliveredCount = 0;

  if (hasTelegram) {
    const targetChatIds = new Set();
    for (const r of recipients) {
      const resolved = resolveTelegramChatId(r.telegram_chat_id);
      if (resolved) targetChatIds.add(resolved);
    }

    if (targetChatIds.size === 0 && isConfiguredSecret(env.TELEGRAM_DEFAULT_CHAT_ID)) {
      targetChatIds.add(env.TELEGRAM_DEFAULT_CHAT_ID);
    }

    for (const chatId of targetChatIds) {
      try {
        const sent = await sendTelegramMessage(chatId, formattedMessage);
        deliveredCount += 1;
        results.push({
          channel: 'telegram',
          telegram_chat_id: chatId,
          status: 'SENT',
          message_id: sent.message_id,
        });
      } catch (err) {
        results.push({
          channel: 'telegram',
          telegram_chat_id: chatId,
          status: 'FAILED',
          error: err.message.slice(0, 200),
        });
      }
    }
  }

  if (hasDiscord) {
    try {
      await sendDiscordWebhook(formattedMessage);
      deliveredCount += 1;
      results.push({
        channel: 'discord',
        status: 'SENT',
      });
    } catch (err) {
      results.push({
        channel: 'discord',
        status: 'FAILED',
        error: err.message.slice(0, 200),
      });
    }
  }

  if (!hasTelegram && !hasDiscord) {
    return {
      delivered: false,
      delivered_count: 0,
      mode: 'SKIPPED_NOT_CONFIGURED',
      reason:
        'TELEGRAM_BOT_TOKEN dan DISCORD_WEBHOOK_URL belum diisi di .env; pengingat internal dicatat di audit log tanpa pengiriman eksternal.',
      results,
    };
  }

  if (results.length === 0) {
    return {
      delivered: false,
      delivered_count: 0,
      mode: 'SKIPPED_NO_CHAT_ID',
      reason:
        'Tidak ada telegram_chat_id internal yang valid (atau isi TELEGRAM_DEFAULT_CHAT_ID di .env).',
      results,
    };
  }

  return {
    delivered: deliveredCount > 0,
    delivered_count: deliveredCount,
    mode: deliveredCount > 0 ? 'DELIVERED' : 'DELIVERY_FAILED',
    reason: null,
    results,
  };
}

/**
 * Pengiriman email eksternal RESMI pasca-Approval Gate (HANYA dipanggil dari approval.service.js
 * di luar transaksi PostgreSQL). Mendukung Resend API (default) dan Nodemailer SMTP.
 */
export async function sendExternalEmail({ to, subject, body, idempotencyKey }) {
  if (!to || typeof to !== 'string' || !to.includes('@')) {
    throw new AppError(
      400,
      'INVALID_RECIPIENT_EMAIL',
      'Stakeholder tujuan tidak memiliki alamat email yang valid.'
    );
  }

  const htmlBody = `<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;line-height:1.6;color:#1e293b;white-space:pre-line;">${escapeHtml(
    body
  )}</div>`;

  if (env.MAIL_PROVIDER === 'smtp') {
    if (!isConfiguredSecret(env.SMTP_USER) || !isConfiguredSecret(env.SMTP_PASS)) {
      throw new AppError(
        503,
        'MAIL_NOT_CONFIGURED',
        'Konfigurasi SMTP (SMTP_USER / SMTP_PASS) belum diisi di .env.'
      );
    }

    const transporter = nodemailer.createTransport({
      host: env.SMTP_HOST,
      port: env.SMTP_PORT,
      secure: env.SMTP_PORT === 465,
      auth: {
        user: env.SMTP_USER,
        pass: env.SMTP_PASS,
      },
      connectionTimeout: env.HTTP_TIMEOUT_MS,
      greetingTimeout: env.HTTP_TIMEOUT_MS,
      socketTimeout: env.HTTP_TIMEOUT_MS,
    });

    const info = await transporter.sendMail({
      from: env.MAIL_FROM,
      to,
      subject,
      text: body,
      html: htmlBody,
    });

    return {
      provider: 'smtp',
      messageId: info.messageId || `smtp-${Date.now()}`,
    };
  }

  // Default: Resend API
  if (!isConfiguredSecret(env.RESEND_API_KEY)) {
    throw new AppError(
      503,
      'MAIL_NOT_CONFIGURED',
      'RESEND_API_KEY belum diisi di .env. Isi RESEND_API_KEY (atau ubah MAIL_PROVIDER=smtp) lalu klik Retry.'
    );
  }

  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${env.RESEND_API_KEY}`,
  };
  if (idempotencyKey) {
    headers['Idempotency-Key'] = idempotencyKey.slice(0, 120);
  }

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      from: env.MAIL_FROM,
      to: [to],
      subject,
      text: body,
      html: htmlBody,
    }),
    signal: AbortSignal.timeout(env.HTTP_TIMEOUT_MS),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const detail = data?.message || data?.name || `HTTP ${res.status}`;
    throw new Error(`Resend API error: ${detail}`);
  }

  return {
    provider: 'resend',
    messageId: data.id || `resend-${Date.now()}`,
  };
}
