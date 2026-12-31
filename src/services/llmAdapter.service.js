import { env } from '../config/env.js';
import { AppError } from '../utils/apiResponse.js';
import { TOOL_JSON_SCHEMAS, validateToolArgs } from '../tools/schemas.js';

export function isConfiguredSecret(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (/^your_/i.test(trimmed)) return false;
  if (/^placeholder/i.test(trimmed)) return false;
  return true;
}

function sanitizeJsonSchemaForGemini(schema) {
  if (!schema || typeof schema !== 'object') return schema;
  const out = {};
  for (const [k, v] of Object.entries(schema)) {
    if (k === 'type' && Array.isArray(v)) {
      const nonNull = v.find((t) => t !== 'null') || 'string';
      out.type = nonNull;
      if (v.includes('null')) {
        out.nullable = true;
      }
    } else if (k === 'enum' && Array.isArray(v)) {
      out.enum = v.filter((item) => item !== null);
    } else if (k === 'properties' && v && typeof v === 'object') {
      out.properties = {};
      for (const [pk, pv] of Object.entries(v)) {
        out.properties[pk] = sanitizeJsonSchemaForGemini(pv);
      }
    } else if (k === 'items' && v && typeof v === 'object') {
      out.items = sanitizeJsonSchemaForGemini(v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

async function callGeminiTool({ systemPrompt, userPrompt, toolSchema, temperature }) {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    env.GEMINI_MODEL
  )}:generateContent`;

  const body = {
    system_instruction: {
      parts: [{ text: systemPrompt }],
    },
    contents: [
      {
        role: 'user',
        parts: [{ text: userPrompt }],
      },
    ],
    tools: [
      {
        function_declarations: [
          {
            name: toolSchema.name,
            description: toolSchema.description,
            parameters: sanitizeJsonSchemaForGemini(toolSchema.parameters),
          },
        ],
      },
    ],
    tool_config: {
      function_calling_config: {
        mode: 'ANY',
        allowed_function_names: [toolSchema.name],
      },
    },
    generationConfig: {
      temperature,
    },
  };

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': env.GEMINI_API_KEY,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(env.HTTP_TIMEOUT_MS),
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw new Error(`Gemini HTTP ${response.status}: ${errText.slice(0, 240)}`);
  }

  const data = await response.json();
  const parts = data?.candidates?.[0]?.content?.parts || [];
  const fnPart = parts.find((p) => p.functionCall && p.functionCall.name === toolSchema.name);

  if (!fnPart || !fnPart.functionCall?.args) {
    throw new Error(`Gemini tidak mengembalikan functionCall "${toolSchema.name}".`);
  }

  return fnPart.functionCall.args;
}

async function callGroqTool({ systemPrompt, userPrompt, toolSchema, temperature }) {
  const endpoint = 'https://api.groq.com/openai/v1/chat/completions';

  const body = {
    model: env.GROQ_MODEL,
    temperature,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    tools: [
      {
        type: 'function',
        function: {
          name: toolSchema.name,
          description: toolSchema.description,
          parameters: toolSchema.parameters,
        },
      },
    ],
    tool_choice: {
      type: 'function',
      function: { name: toolSchema.name },
    },
  };

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${env.GROQ_API_KEY}`,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(env.HTTP_TIMEOUT_MS),
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw new Error(`Groq HTTP ${response.status}: ${errText.slice(0, 240)}`);
  }

  const data = await response.json();
  const toolCalls = data?.choices?.[0]?.message?.tool_calls || [];
  const match = toolCalls.find((tc) => tc.function?.name === toolSchema.name);

  if (!match || !match.function?.arguments) {
    throw new Error(`Groq tidak mengembalikan tool_call "${toolSchema.name}".`);
  }

  let parsedArgs;
  try {
    parsedArgs =
      typeof match.function.arguments === 'string'
        ? JSON.parse(match.function.arguments)
        : match.function.arguments;
  } catch (err) {
    throw new Error(`Argumen JSON tool Groq tidak valid: ${err.message}`);
  }

  return parsedArgs;
}

/**
 * Menjalankan tool calling LLM dengan failover otomatis:
 * Gemini API (utama) -> Groq API (cadangan), seluruhnya memakai AbortSignal.timeout
 * dan validasi ketat Zod sebelum hasilnya dikembalikan.
 */
export async function invokeToolCall({
  systemPrompt,
  userPrompt,
  toolName,
  temperature = 0.2,
}) {
  const toolSchema = TOOL_JSON_SCHEMAS[toolName];
  if (!toolSchema) {
    throw new AppError(500, 'UNKNOWN_TOOL', `Skema tool "${toolName}" tidak ditemukan.`);
  }

  const hasGemini = isConfiguredSecret(env.GEMINI_API_KEY);
  const hasGroq = isConfiguredSecret(env.GROQ_API_KEY);

  if (!hasGemini && !hasGroq) {
    throw new AppError(
      503,
      'LLM_NOT_CONFIGURED',
      'GEMINI_API_KEY dan GROQ_API_KEY belum diisi pada environment (.env). Isi minimal salah satunya untuk menjalankan fitur AI Agent.'
    );
  }

  const start = Date.now();
  let primaryError = null;

  if (hasGemini) {
    try {
      const rawArgs = await callGeminiTool({
        systemPrompt,
        userPrompt,
        toolSchema,
        temperature,
      });
      const validatedArgs = validateToolArgs(toolName, rawArgs);
      return {
        provider: 'gemini',
        model: env.GEMINI_MODEL,
        toolName,
        args: validatedArgs,
        latencyMs: Date.now() - start,
        failoverUsed: false,
        failoverReason: null,
      };
    } catch (err) {
      primaryError = err;
    }
  }

  if (hasGroq) {
    try {
      const rawArgs = await callGroqTool({
        systemPrompt,
        userPrompt,
        toolSchema,
        temperature,
      });
      const validatedArgs = validateToolArgs(toolName, rawArgs);
      return {
        provider: 'groq',
        model: env.GROQ_MODEL,
        toolName,
        args: validatedArgs,
        latencyMs: Date.now() - start,
        failoverUsed: Boolean(primaryError),
        failoverReason: primaryError ? primaryError.message.slice(0, 200) : null,
      };
    } catch (groqErr) {
      const reason = primaryError
        ? `Gemini gagal (${primaryError.message.slice(0, 120)}); Groq failover juga gagal (${groqErr.message.slice(0, 120)})`
        : `Groq gagal (${groqErr.message.slice(0, 160)})`;
      throw new AppError(503, 'LLM_UNAVAILABLE', `Layanan LLM tidak tersedia: ${reason}`);
    }
  }

  throw new AppError(
    503,
    'LLM_UNAVAILABLE',
    `Gemini gagal (${primaryError?.message?.slice(0, 160) || 'unknown'}) dan GROQ_API_KEY belum dikonfigurasi untuk failover.`
  );
}
