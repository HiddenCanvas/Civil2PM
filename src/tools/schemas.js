import { z } from 'zod';
import { AppError } from '../utils/apiResponse.js';
import { isValidIsoDate } from '../utils/dateUtc.js';

const slugKeySchema = z
  .string()
  .trim()
  .min(2)
  .max(40)
  .regex(/^[a-z0-9_-]+$/, 'temp_key harus lowercase alfanumerik, underscore, atau tanda hubung.');

const uuidSchema = z.string().uuid('Harus berupa UUID yang valid.');
const isoDateSchema = z
  .string()
  .refine(isValidIsoDate, 'Tanggal harus berformat YYYY-MM-DD yang valid.');

const taskStatusEnum = z.enum(['NOT_STARTED', 'IN_PROGRESS', 'DELAYED', 'COMPLETED']);
const urgencyEnum = z.enum(['LOW', 'MEDIUM', 'HIGH']);

/**
 * Definisi JSON Schema netral (Provider-Agnostic) untuk 7 Tool AI Civil2PM Agent.
 * Dikonversi otomatis oleh llmAdapter.service.js ke format Gemini API maupun Groq API.
 */
export const TOOL_JSON_SCHEMAS = Object.freeze({
  create_project_wbs: {
    name: 'create_project_wbs',
    description:
      'Memecah spesifikasi proyek konstruksi menjadi Work Breakdown Structure (WBS) berurutan memakai temp_key (slug, bukan UUID) dan depends_on_keys.',
    parameters: {
      type: 'object',
      properties: {
        tasks: {
          type: 'array',
          description: 'Daftar 4 sampai 12 fase pekerjaan konstruksi berurutan secara logis.',
          items: {
            type: 'object',
            properties: {
              temp_key: {
                type: 'string',
                description: 'Slug unik huruf kecil tanpa spasi (mis. galian, pondasi, pasang_bata).',
              },
              title: {
                type: 'string',
                description: 'Nama fase pekerjaan konstruksi yang jelas dalam Bahasa Indonesia.',
              },
              duration_days: {
                type: 'integer',
                description: 'Estimasi durasi pengerjaan dalam hari kalender (bilangan bulat >= 1).',
              },
              depends_on_keys: {
                type: 'array',
                description: 'Daftar temp_key fase pendahulu (kosong jika fase pertama).',
                items: { type: 'string' },
              },
              recommended_role: {
                type: 'string',
                description: 'Peran penanggung jawab yang disarankan (mis. Pengawas Lapangan, Subkon Dinding).',
              },
            },
            required: ['temp_key', 'title', 'duration_days', 'depends_on_keys'],
          },
        },
        planning_notes: {
          type: 'string',
          description: 'Catatan singkat pertimbangan urutan pekerjaan dan kendala lapangan.',
        },
      },
      required: ['tasks'],
    },
  },

  extract_slippage_intent: {
    name: 'extract_slippage_intent',
    description:
      'Mengekstrak maksud laporan kendala lapangan berbahasa alami menjadi task terdampak, jumlah hari keterlambatan, ringkasan alasan, dan tingkat urgensi.',
    parameters: {
      type: 'object',
      properties: {
        matched_task_id: {
          type: ['string', 'null'],
          description:
            'UUID persis dari daftar task proyek yang mengalami kendala. Kosongkan string atau null jika ambigu/tidak ditemukan.',
        },
        delay_days: {
          type: 'integer',
          description: 'Jumlah hari keterlambatan (bilangan bulat >= 0).',
        },
        reason_summary: {
          type: 'string',
          description: 'Ringkasan padat penyebab kendala dalam Bahasa Indonesia (maks 240 karakter).',
        },
        urgency_level: {
          type: 'string',
          enum: ['LOW', 'MEDIUM', 'HIGH'],
          description: 'Tingkat urgensi: LOW (0-1 hari), MEDIUM (2-3 hari), HIGH (>=4 hari atau kritis).',
        },
        needs_clarification: {
          type: 'boolean',
          description: 'True jika fase pekerjaan atau durasi keterlambatan tidak bisa ditentukan.',
        },
        clarification_question: {
          type: ['string', 'null'],
          description: 'Pertanyaan singkat ke PM jika needs_clarification bernilai true, atau null jika tidak perlu.',
        },
      },
      required: ['delay_days', 'reason_summary', 'urgency_level', 'needs_clarification'],
    },
  },

  send_internal_reminder: {
    name: 'send_internal_reminder',
    description:
      'Menyusun pesan pengingat internal singkat yang langsung dikirim ke pengawas/tim internal melalui Telegram atau Discord.',
    parameters: {
      type: 'object',
      properties: {
        message_text: {
          type: 'string',
          description: 'Isi pesan pengingat lapangan yang jelas dan actionable dalam Bahasa Indonesia.',
        },
        urgency_level: {
          type: 'string',
          enum: ['LOW', 'MEDIUM', 'HIGH'],
        },
      },
      required: ['message_text', 'urgency_level'],
    },
  },

  propose_schedule_resync: {
    name: 'propose_schedule_resync',
    description:
      'Mencatat usulan revisi jadwal hasil kalkulasi deterministik cascadeEngine ke antrean Approval Gate.',
    parameters: {
      type: 'object',
      properties: {
        reason_summary: { type: 'string' },
        max_shift_days: { type: 'integer' },
        estimated_cost_impact: { type: 'number' },
      },
      required: ['reason_summary', 'max_shift_days', 'estimated_cost_impact'],
    },
  },

  draft_external_notice: {
    name: 'draft_external_notice',
    description:
      'Menyusun draf email pemberitahuan penyesuaian jadwal formal kepada subkontraktor atau pemasok eksternal menggunakan tanggal pasti hasil engine deterministik.',
    parameters: {
      type: 'object',
      properties: {
        drafts: {
          type: 'array',
          description: 'Daftar draf email eksternal, satu per stakeholder terdampak.',
          items: {
            type: 'object',
            properties: {
              stakeholder_id: {
                type: 'string',
                description: 'UUID persis stakeholder eksternal tujuan dari daftar yang diberikan.',
              },
              related_task_id: {
                type: 'string',
                description: 'UUID task utama milik stakeholder yang bergeser jadwalnya.',
              },
              subject: {
                type: 'string',
                description: 'Subjek email formal dan jelas (maks 140 karakter).',
              },
              body: {
                type: 'string',
                description:
                  'Isi email formal Bahasa Indonesia yang menyebut tanggal lama dan tanggal usulan baru persis sesuai data deterministik.',
              },
            },
            required: ['stakeholder_id', 'subject', 'body'],
          },
        },
      },
      required: ['drafts'],
    },
  },

  update_project_wbs: {
    name: 'update_project_wbs',
    description:
      'Menangani instruksi cepat PM (AI Re-Adjust) untuk menambah, mengubah, atau menghapus fase kerja beserta relasi ketergantungannya.',
    parameters: {
      type: 'object',
      properties: {
        change_summary: {
          type: 'string',
          description: 'Ringkasan singkat perubahan WBS yang dilakukan.',
        },
        add_tasks: {
          type: 'array',
          description: 'Daftar fase baru yang ditambahkan.',
          items: {
            type: 'object',
            properties: {
              temp_key: { type: 'string' },
              title: { type: 'string' },
              duration_days: { type: 'integer' },
              start_date: {
                type: 'string',
                description: 'Opsional format YYYY-MM-DD; kosongkan agar dihitung otomatis setelah pendahulunya.',
              },
              depends_on_task_ids: {
                type: 'array',
                description: 'Daftar UUID task eksisting yang menjadi pendahulu fase baru ini.',
                items: { type: 'string' },
              },
              depends_on_keys: {
                type: 'array',
                description: 'Daftar temp_key fase baru lain yang menjadi pendahulu.',
                items: { type: 'string' },
              },
            },
            required: ['temp_key', 'title', 'duration_days'],
          },
        },
        update_tasks: {
          type: 'array',
          description: 'Daftar perubahan pada fase eksisting (gunakan UUID task_id persis).',
          items: {
            type: 'object',
            properties: {
              task_id: { type: 'string' },
              title: { type: 'string' },
              duration_days: { type: 'integer' },
              start_date: { type: 'string' },
              status: {
                type: 'string',
                enum: ['NOT_STARTED', 'IN_PROGRESS', 'DELAYED', 'COMPLETED'],
              },
              progress_pct: { type: 'integer' },
            },
            required: ['task_id'],
          },
        },
        remove_task_ids: {
          type: 'array',
          description: 'Daftar UUID task eksisting yang dihapus sesuai perintah PM.',
          items: { type: 'string' },
        },
      },
      required: ['change_summary'],
    },
  },

  generate_status_report: {
    name: 'generate_status_report',
    description:
      'Menyusun narasi laporan status eksekutif dalam format Markdown berdasarkan metrik deterministik database terbaru.',
    parameters: {
      type: 'object',
      properties: {
        summary_markdown: {
          type: 'string',
          description:
            'Laporan eksekutif Markdown dalam Bahasa Indonesia (ringkas, terstruktur dengan heading & poin, akurat mengikuti angka metrik yang diberikan).',
        },
      },
      required: ['summary_markdown'],
    },
  },
});

/**
 * Zod Guardrail untuk memvalidasi setiap output tool AI sebelum menyentuh logika bisnis / DB.
 */
export const TOOL_ZOD_SCHEMAS = Object.freeze({
  create_project_wbs: z.object({
    tasks: z
      .array(
        z.object({
          temp_key: slugKeySchema,
          title: z.string().trim().min(2).max(150),
          duration_days: z.coerce.number().int().min(1).max(365),
          depends_on_keys: z.array(slugKeySchema).default([]),
          recommended_role: z.string().trim().max(100).optional(),
        })
      )
      .min(3, 'WBS minimal harus memiliki 3 fase pekerjaan.')
      .max(15, 'WBS maksimal 15 fase pekerjaan.'),
    planning_notes: z.string().trim().max(1000).optional(),
  }),

  extract_slippage_intent: z.object({
    matched_task_id: z
      .union([uuidSchema, z.literal(''), z.null()])
      .optional()
      .transform((v) => (v ? v : null)),
    delay_days: z.coerce.number().int().min(0).max(180),
    reason_summary: z.string().trim().min(3).max(255),
    urgency_level: urgencyEnum.default('MEDIUM'),
    needs_clarification: z.boolean().default(false),
    clarification_question: z
      .union([z.string().trim().max(300), z.null()])
      .optional()
      .transform((v) => (v ? v : null)),
  }),

  send_internal_reminder: z.object({
    message_text: z.string().trim().min(5).max(1500),
    urgency_level: urgencyEnum.default('MEDIUM'),
  }),

  propose_schedule_resync: z.object({
    reason_summary: z.string().trim().min(3).max(255),
    max_shift_days: z.coerce.number().int().min(0).max(365),
    estimated_cost_impact: z.coerce.number().min(0),
  }),

  draft_external_notice: z.object({
    drafts: z
      .array(
        z.object({
          stakeholder_id: uuidSchema,
          related_task_id: z
            .union([uuidSchema, z.literal(''), z.null()])
            .optional()
            .transform((v) => (v ? v : null)),
          subject: z.string().trim().min(3).max(140),
          body: z.string().trim().min(10).max(4000),
        })
      )
      .max(20),
  }),

  update_project_wbs: z.object({
    change_summary: z.string().trim().min(3).max(255),
    add_tasks: z
      .array(
        z.object({
          temp_key: slugKeySchema,
          title: z.string().trim().min(2).max(150),
          duration_days: z.coerce.number().int().min(1).max(365),
          start_date: z
            .union([isoDateSchema, z.literal(''), z.null()])
            .optional()
            .transform((v) => (v ? v : null)),
          depends_on_task_ids: z.array(uuidSchema).default([]),
          depends_on_keys: z.array(slugKeySchema).default([]),
        })
      )
      .max(10)
      .default([]),
    update_tasks: z
      .array(
        z.object({
          task_id: uuidSchema,
          title: z.string().trim().min(2).max(150).optional(),
          duration_days: z.coerce.number().int().min(1).max(365).optional(),
          start_date: isoDateSchema.optional(),
          status: taskStatusEnum.optional(),
          progress_pct: z.coerce.number().int().min(0).max(100).optional(),
        })
      )
      .max(20)
      .default([]),
    remove_task_ids: z.array(uuidSchema).max(20).default([]),
  }),

  generate_status_report: z.object({
    summary_markdown: z.string().trim().min(20).max(6000),
  }),
});

export function validateToolArgs(toolName, rawArgs) {
  const schema = TOOL_ZOD_SCHEMAS[toolName];
  if (!schema) {
    throw new AppError(500, 'UNKNOWN_TOOL', `Tool tidak terdaftar: ${toolName}`);
  }

  const parsed = schema.safeParse(rawArgs);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((i) => `${i.path.join('.') || 'root'}: ${i.message}`)
      .join('; ');
    throw new AppError(
      422,
      'INVALID_TOOL_OUTPUT',
      `Output tool AI "${toolName}" gagal lolos validasi Zod: ${details}`
    );
  }
  return parsed.data;
}
