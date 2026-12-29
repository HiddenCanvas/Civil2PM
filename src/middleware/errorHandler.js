import { AppError, sendError } from '../utils/apiResponse.js';
import { redactString } from '../utils/redact.js';

export function notFoundHandler(req, res) {
  return sendError(res, {
    statusCode: 404,
    code: 'NOT_FOUND',
    message: `Endpoint tidak ditemukan: ${req.method} ${req.originalUrl}`,
  });
}

export function errorHandler(err, _req, res, _next) {
  if (res.headersSent) {
    return;
  }

  if (err instanceof AppError) {
    return sendError(res, {
      statusCode: err.statusCode,
      code: err.code,
      message: err.message,
    });
  }

  if (err?.type === 'entity.parse.failed' || (err instanceof SyntaxError && err.status === 400)) {
    return sendError(res, {
      statusCode: 400,
      code: 'INVALID_JSON',
      message: 'Format JSON pada request body tidak valid.',
    });
  }

  if (err?.type === 'entity.too.large') {
    return sendError(res, {
      statusCode: 413,
      code: 'PAYLOAD_TOO_LARGE',
      message: 'Ukuran request melebihi batas maksimal 256KB.',
    });
  }

  // Mapping error kode PostgreSQL standar (termasuk 6 fungsi trigger 3NF)
  if (err?.code === '22P02') {
    return sendError(res, {
      statusCode: 400,
      code: 'INVALID_IDENTIFIER',
      message: 'Format UUID atau tipe data input tidak valid.',
    });
  }

  if (err?.code === '23505') {
    return sendError(res, {
      statusCode: 409,
      code: 'DUPLICATE_RESOURCE',
      message: 'Data unik sudah ada atau terjadi konflik idempotency.',
    });
  }

  if (err?.code === '23503') {
    return sendError(res, {
      statusCode: 400,
      code: 'REFERENCE_ERROR',
      message: 'Referensi relasi data (foreign key) tidak valid atau tidak ditemukan.',
    });
  }

  if (err?.code === '23514') {
    return sendError(res, {
      statusCode: 400,
      code: 'INTEGRITY_VIOLATION',
      message: err.message || 'Data melanggar aturan integritas database.',
    });
  }

  console.error('[errorHandler]', redactString(err?.message || 'Unknown error'));
  return sendError(res, {
    statusCode: 500,
    code: 'INTERNAL_ERROR',
    message: 'Terjadi kesalahan internal pada server.',
  });
}
