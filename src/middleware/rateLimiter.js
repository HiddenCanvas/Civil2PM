import rateLimit from 'express-rate-limit';
import { sendError } from '../utils/apiResponse.js';

function createLimitHandler(message) {
  return (_req, res) =>
    sendError(res, {
      statusCode: 429,
      code: 'RATE_LIMITED',
      message,
    });
}

export const apiRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 120,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  handler: createLimitHandler('Terlalu banyak permintaan API. Coba lagi dalam 1 menit.'),
});

export const agentRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 15,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  handler: createLimitHandler(
    'Batas pemanggilan AI Agent tercapai (maks. 15 permintaan/menit). Tunggu sebentar lalu coba lagi.'
  ),
});
