// Free hosted AI: Groq's OpenAI-compatible API (console.groq.com — free tier, no card).
//
// Same instructions and same output format as the Claude and Ollama extractors, and the same checks
// afterwards: the model only suggests; buildDraft() verifies every word it quotes and our code does
// all the maths. Nothing here can invent an amount.
//
// Groq retires model IDs every few months (llama-3.3-70b-versatile was shut down in Aug 2026), so
// when GROQ_MODEL is not set the app asks Groq which models are live and picks the best one it offers.
import { z } from 'zod/v4';
import { SYSTEM, FieldsSchema, ExtractError, customerTable, type ExtractUsage } from './claude.ts';
import type { ExtractedFields } from './fields.ts';
import type { NamedCustomer } from './names.ts';

export interface GroqModel {
  apiKey: string;
  /** e.g. openai/gpt-oss-120b */
  model: string;
  /** default https://api.groq.com/openai/v1 (tests point this at a fake) */
  baseUrl?: string;
  timeoutMs?: number;
}

export const GROQ_BASE = 'https://api.groq.com/openai/v1';

/** Chat models we'd like, best first. The first one Groq actually offers wins. */
export const GROQ_CHAT_PREFERENCE = [
  'openai/gpt-oss-120b',
  'qwen/qwen3.8-27b',
  'qwen/qwen3.6-27b',
  'openai/gpt-oss-20b',
  'llama-3.3-70b-versatile',
] as const;

/** Speech-to-text models we'd like, best first. v3 is more accurate for Tamil than turbo. */
export const GROQ_STT_PREFERENCE = ['whisper-large-v3', 'whisper-large-v3-turbo'] as const;

const base = (m: { baseUrl?: string }) => (m.baseUrl || GROQ_BASE).replace(/\/$/, '');

/** Model ids Groq is serving right now. Empty list if it can't be asked. */
export async function listGroqModels(o: { apiKey: string; baseUrl?: string; timeoutMs?: number }): Promise<string[]> {
  try {
    const r = await fetch(`${base(o)}/models`, {
      headers: { authorization: `Bearer ${o.apiKey}` },
      signal: AbortSignal.timeout(o.timeoutMs ?? 10_000),
    });
    if (!r.ok) return [];
    const body = await r.json() as { data?: Array<{ id?: unknown }> };
    return (body.data ?? []).map((d) => String(d.id ?? '')).filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * Pick the best model Groq is serving from `preference`. Falls back to the first preference when the
 * list can't be fetched (an offline check shouldn't stop the app from starting).
 */
export function chooseModel(available: string[], preference: readonly string[]): string {
  const have = new Set(available);
  return preference.find((p) => have.has(p)) ?? preference[0]!;
}

const JSON_SCHEMA = z.toJSONSchema(FieldsSchema);

/** Groq rejects an unknown parameter with 400 instead of ignoring it; this spots that so we can retry without it. */
const rejectsParam = (status: number, text: string, ...names: string[]) =>
  status === 400 && names.some((n) => text.includes(n));

/**
 * One JSON call to Groq. Asks for strict `json_schema` output and, if this model doesn't support it,
 * retries once with plain JSON mode and the schema spelled out in the prompt. The reply is validated
 * against `schema` either way, so a model that ignores the shape fails here rather than downstream.
 */
export async function groqJson<T>(
  m: GroqModel, system: string, user: string, schema: z.ZodType<T>, jsonSchema: object = z.toJSONSchema(schema),
): Promise<{ value: T; usage: ExtractUsage }> {
  const started = Date.now();
  const url = `${base(m)}/chat/completions`;
  const reasoning = m.model.startsWith('openai/gpt-oss') ? { reasoning_effort: 'low' } : {};

  const call = async (strict: boolean, withReasoning: boolean) => {
    const sys = strict ? system : `${system}\n\nReply with JSON only, matching this schema exactly:\n${JSON.stringify(jsonSchema)}`;
    const body = {
      model: m.model,
      temperature: 0,
      ...(withReasoning ? reasoning : {}),
      response_format: strict
        ? { type: 'json_schema', json_schema: { name: 'fields', strict: true, schema: jsonSchema } }
        : { type: 'json_object' },
      messages: [{ role: 'system', content: sys }, { role: 'user', content: user }],
    };
    let r: Response;
    try {
      r = await fetch(url, {
        method: 'POST',
        headers: { authorization: `Bearer ${m.apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(m.timeoutMs ?? 30_000),
      });
    } catch (e) {
      throw new ExtractError(`Groq unreachable: ${String(e)}`);
    }
    return { status: r.status, text: await r.text() };
  };

  let r = await call(true, true);
  // This model doesn't take reasoning_effort, or doesn't do strict schemas: try the plainer request.
  if (rejectsParam(r.status, r.text, 'reasoning_effort')) r = await call(true, false);
  if (rejectsParam(r.status, r.text, 'json_schema', 'response_format')) r = await call(false, true);

  if (r.status === 401 || r.status === 403) throw new ExtractError('Groq key is not valid — check GROQ_API_KEY');
  if (r.status === 429) throw new ExtractError('Groq is rate limited, wait a moment');
  if (r.status === 404) throw new ExtractError(`Groq has no model "${m.model}" — set GROQ_MODEL to one it serves`);
  if (r.status < 200 || r.status >= 300) throw new ExtractError(`Groq error ${r.status}: ${r.text.slice(0, 200)}`);

  const body = (() => { try { return JSON.parse(r.text); } catch { return {}; } })() as {
    choices?: Array<{ message?: { content?: unknown }; finish_reason?: unknown }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  };
  const content = body.choices?.[0]?.message?.content;
  if (typeof content !== 'string') throw new ExtractError('Groq returned no text');
  if (body.choices?.[0]?.finish_reason === 'length') throw new ExtractError('Groq output was cut off');

  let raw: unknown;
  try { raw = JSON.parse(content); } catch { throw new ExtractError('Groq output was not JSON'); }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new ExtractError('Groq output did not match the format');

  return {
    value: parsed.data,
    usage: {
      model: m.model,
      inputTokens: body.usage?.prompt_tokens ?? 0,
      outputTokens: body.usage?.completion_tokens ?? 0,
      ms: Date.now() - started,
    },
  };
}

export async function groqExtract(
  m: GroqModel, transcript: string, knownCustomers: NamedCustomer[], opts: { onUsage?: (u: ExtractUsage) => void } = {},
): Promise<ExtractedFields> {
  const { value, usage } = await groqJson(
    m, SYSTEM,
    `Known customers (id | name):\n${customerTable(knownCustomers)}\n\n<transcript>${transcript}</transcript>`,
    FieldsSchema, JSON_SCHEMA,
  );
  opts.onUsage?.(usage);
  return value;
}
