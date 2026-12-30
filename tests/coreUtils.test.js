import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addDaysUtc,
  computeInclusiveDuration,
  computeInclusiveEndDate,
  diffDaysUtc,
  isValidIsoDate,
  maxIsoDate,
  minIsoDate,
} from '../src/utils/dateUtc.js';
import { maskEmail, redactPayload, sanitizePublicStakeholder } from '../src/utils/redact.js';

test('dateUtc: konvensi inklusif end_date = start_date + (duration_days - 1)', () => {
  assert.equal(computeInclusiveEndDate('2027-01-02', 4), '2027-01-05');
  assert.equal(computeInclusiveEndDate('2027-01-06', 1), '2027-01-06');
  assert.equal(computeInclusiveEndDate('2027-01-27', 7), '2027-02-02');
  assert.equal(computeInclusiveDuration('2027-01-02', '2027-01-05'), 4);
});

test('dateUtc: validasi kalender & aritmetika lintas bulan/kabisat', () => {
  assert.equal(isValidIsoDate('2028-02-29'), true);
  assert.equal(isValidIsoDate('2027-02-29'), false);
  assert.equal(isValidIsoDate('2027-02-30'), false);
  assert.equal(addDaysUtc('2027-01-30', 4), '2027-02-03');
  assert.equal(diffDaysUtc('2027-01-02', '2027-01-06'), 4);
  assert.equal(maxIsoDate('2027-01-05', '2027-01-10'), '2027-01-10');
  assert.equal(minIsoDate('2027-01-05', '2027-01-10'), '2027-01-05');
});

test('redact: menyamarkan email, telegram_chat_id, dan API key dalam payload nested', () => {
  assert.equal(maskEmail('demo.karyabata@example.com'), 'de***@example.com');

  const raw = {
    recipient_email: 'demo.karyabata@example.com',
    telegram_chat_id: '123456789',
    nested: {
      gemini_api_key: ['AIza', 'SyDummySecretValue123456789012345'].join(''),
      auth_key_text: `Key: ${['AQ.', 'Ab8RN6TestFixture000000000000000'].join('')}`,
      note: 'Hubungi admin@konstruksi.id atau Bearer secretToken12345',
      safe_number: 4,
    },
  };

  const redacted = redactPayload(raw);
  assert.equal(redacted.recipient_email, 'de***@example.com');
  assert.equal(redacted.telegram_chat_id, '[REDACTED_CHAT_ID]');
  assert.equal(redacted.nested.gemini_api_key, '[REDACTED]');
  assert.equal(redacted.nested.auth_key_text, 'Key: [REDACTED_KEY]');
  assert.match(redacted.nested.note, /ad\*\*\*@konstruksi\.id/);
  assert.match(redacted.nested.note, /Bearer \[REDACTED_TOKEN\]/);
  assert.equal(redacted.nested.safe_number, 4);
});

test('redact: sanitizePublicStakeholder menghapus email & telegram_chat_id', () => {
  const pub = sanitizePublicStakeholder({
    id: '22222222-2222-4222-8222-222222222201',
    name: 'Budi Santoso',
    category: 'INTERNAL',
    role_title: 'Pengawas Lapangan',
    email: 'budi@example.com',
    telegram_chat_id: '99999',
    is_active: true,
  });

  assert.deepEqual(pub, {
    id: '22222222-2222-4222-8222-222222222201',
    name: 'Budi Santoso',
    category: 'INTERNAL',
    role_title: 'Pengawas Lapangan',
    is_active: true,
  });
  assert.equal('email' in pub, false);
  assert.equal('telegram_chat_id' in pub, false);
});
