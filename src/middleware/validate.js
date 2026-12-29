import { sendError } from '../utils/apiResponse.js';

function formatZodIssues(issues) {
  return issues
    .map((issue) => {
      const loc = issue.path.length > 0 ? `${issue.path.join('.')}: ` : '';
      return `${loc}${issue.message}`;
    })
    .join('; ');
}

export function validate({ body, params, query } = {}) {
  return (req, res, next) => {
    req.validated = req.validated || {};

    if (params) {
      const result = params.safeParse(req.params);
      if (!result.success) {
        return sendError(res, {
          statusCode: 400,
          code: 'VALIDATION_ERROR',
          message: `Parameter URL tidak valid: ${formatZodIssues(result.error.issues)}`,
        });
      }
      req.validated.params = result.data;
    }

    if (query) {
      const result = query.safeParse(req.query);
      if (!result.success) {
        return sendError(res, {
          statusCode: 400,
          code: 'VALIDATION_ERROR',
          message: `Query string tidak valid: ${formatZodIssues(result.error.issues)}`,
        });
      }
      req.validated.query = result.data;
    }

    if (body) {
      const result = body.safeParse(req.body);
      if (!result.success) {
        return sendError(res, {
          statusCode: 400,
          code: 'VALIDATION_ERROR',
          message: `Payload request tidak valid: ${formatZodIssues(result.error.issues)}`,
        });
      }
      req.validated.body = result.data;
      req.body = result.data;
    }

    return next();
  };
}
