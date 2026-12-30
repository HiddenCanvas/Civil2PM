const SENSITIVE_KEY_PATTERNS = [
  /email/i,
  /telegram/i,
  /chat_?id/i,
  /api_?key/i,
  /token/i,
  /secret/i,
  /password/i,
  /authorization/i,
  /webhook/i,
  /smtp_?pass/i,
  /database_?url/i,
];

const EMAIL_RE = /\b([A-Za-z0-9._%+-]{1,64})@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g;
const BEARER_RE = /\b(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi;
const API_KEY_PREFIX_RE = /\b(AIza[0-9A-Za-z_-]{20,}|AQ\.[0-9A-Za-z_-]{20,}|gsk_[0-9A-Za-z]{20,}|re_[0-9A-Za-z_]{16,}|\d{7,12}:[A-Za-z0-9_-]{25,})\b/g;
const POSTGRES_URI_RE = /\bpostgres(?:ql)?:\/\/[^\s"'`]+/gi;

const MAX_DEPTH = 8;
const MAX_STRING_LEN = 1200;

export function maskEmail(email) {
  if (typeof email !== 'string' || !email.includes('@')) return '[REDACTED_EMAIL]';
  const [local, domain] = email.split('@');
  const prefix = local.slice(0, 2);
  return `${prefix}***@${domain}`;
}

export function redactString(text) {
  if (typeof text !== 'string') return text;
  let cleaned = text
    .replace(POSTGRES_URI_RE, '[REDACTED_DB_URI]')
    .replace(BEARER_RE, '$1[REDACTED_TOKEN]')
    .replace(API_KEY_PREFIX_RE, '[REDACTED_KEY]')
    .replace(EMAIL_RE, (full) => maskEmail(full));

  if (cleaned.length > MAX_STRING_LEN) {
    cleaned = `${cleaned.slice(0, MAX_STRING_LEN)}...[truncated]`;
  }
  return cleaned;
}

function isSensitiveKey(key) {
  return SENSITIVE_KEY_PATTERNS.some((pattern) => pattern.test(key));
}

function redactFieldByKey(key, value) {
  if (value === null || value === undefined) return value;
  if (/email/i.test(key) && typeof value === 'string') {
    return maskEmail(value);
  }
  if (/telegram|chat_?id/i.test(key)) {
    return '[REDACTED_CHAT_ID]';
  }
  return '[REDACTED]';
}

export function redactPayload(input, depth = 0, seen = new WeakSet()) {
  if (input === null || input === undefined) return input;
  if (typeof input === 'string') return redactString(input);
  if (typeof input === 'number' || typeof input === 'boolean') return input;
  if (input instanceof Date) return input.toISOString();

  if (depth >= MAX_DEPTH) {
    return '[MAX_DEPTH_REACHED]';
  }

  if (typeof input === 'object') {
    if (seen.has(input)) return '[CIRCULAR]';
    seen.add(input);

    if (Array.isArray(input)) {
      return input.slice(0, 100).map((item) => redactPayload(item, depth + 1, seen));
    }

    const result = {};
    for (const [key, value] of Object.entries(input)) {
      if (isSensitiveKey(key)) {
        result[key] = redactFieldByKey(key, value);
      } else {
        result[key] = redactPayload(value, depth + 1, seen);
      }
    }
    return result;
  }

  return String(input);
}

/**
 * Minimasi data stakeholder untuk halaman /api/public/owner/:shareToken
 * Menghapus kontak pribadi (email & telegram_chat_id) sepenuhnya.
 */
export function sanitizePublicStakeholder(row) {
  if (!row || typeof row !== 'object') return null;
  return {
    id: row.id ?? row.stakeholder_id ?? null,
    name: row.name,
    category: row.category,
    role_title: row.role_title ?? null,
    is_active: row.is_active ?? true,
  };
}
