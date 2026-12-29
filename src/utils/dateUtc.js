const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_DAY = 86_400_000;

export function isValidIsoDate(value) {
  if (typeof value !== 'string') return false;
  const match = ISO_DATE_RE.exec(value);
  if (!match) return false;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));

  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

export function toIsoDateString(input) {
  if (typeof input === 'string') {
    const trimmed = input.trim();
    const candidate = trimmed.length >= 10 ? trimmed.slice(0, 10) : trimmed;
    if (isValidIsoDate(candidate)) {
      return candidate;
    }
    throw new RangeError(`Tanggal ISO tidak valid: ${input}`);
  }

  if (input instanceof Date && !Number.isNaN(input.getTime())) {
    return formatUtcDate(input);
  }

  throw new TypeError(`Tipe tanggal tidak didukung: ${typeof input}`);
}

export function parseUtcDate(isoDate) {
  const normalized = toIsoDateString(isoDate);
  const [year, month, day] = normalized.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day));
}

export function formatUtcDate(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    throw new RangeError('Objek Date tidak valid.');
  }
  const year = String(date.getUTCFullYear()).padStart(4, '0');
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function addDaysUtc(isoDate, days) {
  if (!Number.isInteger(days)) {
    throw new TypeError(`days harus berupa bilangan bulat, diterima: ${days}`);
  }
  const base = parseUtcDate(isoDate);
  const next = new Date(base.getTime() + days * MS_PER_DAY);
  return formatUtcDate(next);
}

export function diffDaysUtc(startIso, endIso) {
  const start = parseUtcDate(startIso);
  const end = parseUtcDate(endIso);
  return Math.round((end.getTime() - start.getTime()) / MS_PER_DAY);
}

/**
 * Konvensi tanggal inklusif Civil2PM:
 * end_date = start_date + (duration_days - 1)
 */
export function computeInclusiveEndDate(startIso, durationDays) {
  if (!Number.isInteger(durationDays) || durationDays < 1) {
    throw new RangeError(`durationDays harus bilangan bulat >= 1, diterima: ${durationDays}`);
  }
  return addDaysUtc(startIso, durationDays - 1);
}

export function computeInclusiveDuration(startIso, endIso) {
  const duration = diffDaysUtc(startIso, endIso) + 1;
  if (duration < 1) {
    throw new RangeError(`endDate (${endIso}) tidak boleh sebelum startDate (${startIso}).`);
  }
  return duration;
}

export function maxIsoDate(dateA, dateB) {
  const a = toIsoDateString(dateA);
  const b = toIsoDateString(dateB);
  return a >= b ? a : b;
}

export function minIsoDate(dateA, dateB) {
  const a = toIsoDateString(dateA);
  const b = toIsoDateString(dateB);
  return a <= b ? a : b;
}

export function todayUtcIso() {
  return formatUtcDate(new Date());
}
