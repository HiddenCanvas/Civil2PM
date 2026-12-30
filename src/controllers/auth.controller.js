import { sendSuccess } from '../utils/apiResponse.js';
import { extractSessionToken } from '../middleware/auth.js';
import * as authService from '../services/auth.service.js';

export async function register(req, res, next) {
  try {
    const { user, sessionToken } = await authService.registerUser({
      ...req.validated.body,
      userAgent: req.get('user-agent'),
      ipAddress: req.ip,
    });
    authService.setSessionCookie(res, sessionToken);
    return sendSuccess(res, { user }, { statusCode: 201 });
  } catch (err) {
    return next(err);
  }
}

export async function login(req, res, next) {
  try {
    const prevToken = extractSessionToken(req);
    const { user, sessionToken } = await authService.loginUser({
      ...req.validated.body,
      userAgent: req.get('user-agent'),
      ipAddress: req.ip,
    });
    if (prevToken) {
      await authService.logoutSession(prevToken).catch(() => {});
    }
    authService.setSessionCookie(res, sessionToken);
    return sendSuccess(res, { user });
  } catch (err) {
    return next(err);
  }
}

export async function demoLogin(req, res, next) {
  try {
    const prevToken = extractSessionToken(req);
    const role = req.validated?.body?.role || 'PM';
    const { user, sessionToken } = await authService.loginDemoAccount({
      role,
      userAgent: req.get('user-agent'),
      ipAddress: req.ip,
    });
    if (prevToken) {
      await authService.logoutSession(prevToken).catch(() => {});
    }
    authService.setSessionCookie(res, sessionToken);
    return sendSuccess(res, { user });
  } catch (err) {
    return next(err);
  }
}

export async function me(req, res, next) {
  try {
    const token = extractSessionToken(req);
    const user = token ? await authService.getSessionUser(token) : null;
    return sendSuccess(res, { authenticated: Boolean(user), user });
  } catch (err) {
    return next(err);
  }
}

export async function logout(req, res, next) {
  try {
    const token = extractSessionToken(req);
    if (token) {
      await authService.logoutSession(token);
    }
    authService.clearSessionCookie(res);
    return sendSuccess(res, { logged_out: true });
  } catch (err) {
    return next(err);
  }
}
