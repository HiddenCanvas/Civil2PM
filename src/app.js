import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import helmet from 'helmet';
import { apiRateLimiter } from './middleware/rateLimiter.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import healthRoutes from './routes/health.routes.js';
import authRoutes from './routes/auth.routes.js';
import adminRoutes from './routes/admin.routes.js';
import projectRoutes from './routes/project.routes.js';
import publicRoutes from './routes/public.routes.js';
import demoRoutes from './routes/demo.routes.js';
import agentRoutes from './routes/agent.routes.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.resolve(__dirname, '..', 'public');

const app = express();

// Wajib di belakang proxy Vercel / Render agar IP rate-limiter akurat
app.set('trust proxy', 1);

// Security headers + CSP allowlist untuk CDN frontend
app.use(
  helmet({
    crossOriginEmbedderPolicy: false,
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: [
          "'self'",
          "'unsafe-inline'",
          "'unsafe-eval'",
          'https://cdn.tailwindcss.com',
          'https://cdn.jsdelivr.net',
          'https://unpkg.com',
          'https://cdnjs.cloudflare.com',
        ],
        scriptSrcAttr: ["'unsafe-inline'"],
        styleSrc: [
          "'self'",
          "'unsafe-inline'",
          'https://cdn.jsdelivr.net',
          'https://unpkg.com',
          'https://cdnjs.cloudflare.com',
          'https://fonts.googleapis.com',
        ],
        fontSrc: [
          "'self'",
          'data:',
          'https://fonts.gstatic.com',
          'https://cdn.jsdelivr.net',
          'https://cdnjs.cloudflare.com',
        ],
        imgSrc: ["'self'", 'data:', 'blob:'],
        connectSrc: ["'self'"],
        objectSrc: ["'none'"],
        frameAncestors: ["'self'"],
      },
    },
  })
);

app.use(express.json({ limit: '256kb' }));
app.use(express.urlencoded({ extended: false, limit: '64kb' }));

// Penyajian static frontend dari public/ (1 repositori terpadu tanpa CORS)
app.use(express.static(publicDir));

// Rute halaman Auth, Workspace PM, Portal Peran & Public Owner Link
app.get('/login', (_req, res, next) => {
  res.sendFile(path.join(publicDir, 'index.html'), (err) => {
    if (err) next();
  });
});

app.get('/workspace', (_req, res, next) => {
  res.sendFile(path.join(publicDir, 'workspace.html'), (err) => {
    if (err) next();
  });
});

app.get('/register', (_req, res, next) => {
  res.sendFile(path.join(publicDir, 'register.html'), (err) => {
    if (err) next();
  });
});

app.get('/demo', (_req, res, next) => {
  res.sendFile(path.join(publicDir, 'demo.html'), (err) => {
    if (err) next();
  });
});

app.get('/portal/supervisor', (_req, res, next) => {
  res.sendFile(path.join(publicDir, 'portal-supervisor.html'), (err) => {
    if (err) next();
  });
});

app.get('/portal/owner', (_req, res, next) => {
  res.sendFile(path.join(publicDir, 'portal-owner.html'), (err) => {
    if (err) next();
  });
});

app.get('/portal/contractor', (_req, res, next) => {
  res.sendFile(path.join(publicDir, 'portal-contractor.html'), (err) => {
    if (err) next();
  });
});

app.get('/portal/admin', (_req, res, next) => {
  res.sendFile(path.join(publicDir, 'portal-admin.html'), (err) => {
    if (err) next();
  });
});

app.get('/owner/:shareToken', (_req, res, next) => {
  res.sendFile(path.join(publicDir, 'owner.html'), (err) => {
    if (err) next();
  });
});

// Routes API
app.use('/api', apiRateLimiter);
app.use('/api', healthRoutes);
app.use('/api/auth', authRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api', publicRoutes);
app.use('/api', projectRoutes);
app.use('/api', demoRoutes);
app.use('/api/agent', agentRoutes);

// Catch-all 404 untuk API + Global Error Handler
app.use('/api', notFoundHandler);
app.use(errorHandler);

export default app;
