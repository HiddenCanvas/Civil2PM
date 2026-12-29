import 'dotenv/config';
import { z } from 'zod';

const isVercel = Boolean(process.env.VERCEL);

const booleanString = z
  .union([z.boolean(), z.string()])
  .optional()
  .transform((val) => {
    if (typeof val === 'boolean') return val;
    if (typeof val === 'string') return val.trim().toLowerCase() === 'true';
    return false;
  });

const optionalTrimmedString = z
  .string()
  .optional()
  .transform((val) => {
    const trimmed = val?.trim();
    return trimmed ? trimmed : undefined;
  });

const envSchema = z
  .object({
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
    DEMO_MODE: booleanString,
    APP_BASE_URL: optionalTrimmedString.transform((val) => val || 'http://localhost:3000'),

    DATABASE_URL: optionalTrimmedString,
    DB_POOL_MAX: z.coerce
      .number()
      .int()
      .min(1)
      .max(20)
      .default(isVercel ? 2 : 5),
    DB_SSL: optionalTrimmedString,

    HTTP_TIMEOUT_MS: z.coerce.number().int().min(3000).max(15000).default(10000),

    GEMINI_API_KEY: optionalTrimmedString,
    GEMINI_MODEL: optionalTrimmedString.transform((val) => val || 'gemini-3.1-flash-lite'),
    GROQ_API_KEY: optionalTrimmedString,
    GROQ_MODEL: optionalTrimmedString.transform((val) => val || 'openai/gpt-oss-120b'),

    TELEGRAM_BOT_TOKEN: optionalTrimmedString,
    TELEGRAM_DEFAULT_CHAT_ID: optionalTrimmedString,
    DISCORD_WEBHOOK_URL: optionalTrimmedString,

    MAIL_PROVIDER: z.enum(['resend', 'smtp']).default('resend'),
    RESEND_API_KEY: optionalTrimmedString,
    MAIL_FROM: optionalTrimmedString.transform(
      (val) => val || 'Civil2PM Demo <onboarding@resend.dev>'
    ),

    SMTP_HOST: optionalTrimmedString.transform((val) => val || 'smtp.gmail.com'),
    SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(465),
    SMTP_USER: optionalTrimmedString,
    SMTP_PASS: optionalTrimmedString,
  })
  .superRefine((data, ctx) => {
    if (data.NODE_ENV !== 'test' && !data.DATABASE_URL) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['DATABASE_URL'],
        message: 'DATABASE_URL wajib diisi di .env atau environment variables.',
      });
    }
    if (data.DATABASE_URL) {
      try {
        const parsed = new URL(data.DATABASE_URL);
        if (!['postgres:', 'postgresql:'].includes(parsed.protocol)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['DATABASE_URL'],
            message: 'DATABASE_URL harus menggunakan skema postgres:// atau postgresql://',
          });
        }
      } catch {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['DATABASE_URL'],
          message: 'Format DATABASE_URL tidak valid.',
        });
      }
    }
  });

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  const details = parsed.error.issues
    .map((issue) => `  - ${issue.path.join('.') || 'env'}: ${issue.message}`)
    .join('\n');
  throw new Error(`[env] Konfigurasi environment tidak valid:\n${details}`);
}

export const env = Object.freeze({
  ...parsed.data,
  IS_VERCEL: isVercel,
});
