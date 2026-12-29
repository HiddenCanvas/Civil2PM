export class AppError extends Error {
  constructor(statusCode, code, message, details = null) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export function sendSuccess(res, data, { statusCode = 200, meta = null } = {}) {
  return res.status(statusCode).json({
    success: true,
    data,
    meta,
    error: null,
  });
}

export function sendError(
  res,
  { statusCode = 500, code = 'INTERNAL_ERROR', message = 'Terjadi kesalahan internal pada server.' } = {}
) {
  return res.status(statusCode).json({
    success: false,
    data: null,
    meta: null,
    error: {
      code,
      message,
    },
  });
}
