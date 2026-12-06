// Free, open model running on our own machine through Ollama (e.g. Gemma 4).
// Same instructions and same output format as the Claude extractor, and the same checks afterwards:
// the model only suggests; buildDraft() verifies every word it quotes and our code does all the maths.
import { z } from 'zod/v4';
import { SYSTEM, FieldsSchema, ExtractError, customerTable, type ExtractUsage } from './claude.ts';
import type { ExtractedFields } from './fields.ts';
import type { NamedCustomer } from './names.ts';

export interface LocalModel {
  /** Ollama server, e.g. http://127.0.0.1:11434 */
  url: string;
  /** e.g. gemma4:e4b */
  model: string;
  timeoutMs?: number;
}

const JSON_SCHEMA = z.toJSONSchema(FieldsSchema);

/**
 * Load the model into memory in the background when the app starts, so the first question of the day
 * isn't the slow one. Waits for Ollama to come up (it may start at the same moment, e.g. at boot).
 */
export async function warmLocalModel(m: LocalModel, log: (s: string) => void, tries = 30): Promise<boolean> {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(`${m.url.replace(/\/$/, '')}/api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        // No messages: Ollama just loads the model and keeps it loaded.
        body: JSON.stringify({ model: m.model, messages: [], keep_alive: -1 }), // -1: never unload
        signal: AbortSignal.timeout(180_000),
      });
      if (r.ok) { log(`local AI ready: ${m.model}`); return true; }
      log(`local AI warm-up: Ollama said ${r.status} ${(await r.text()).slice(0, 200)}`);
      return false; // e.g. model not downloaded: retrying won't help
    } catch {
      await new Promise((res) => setTimeout(res, 2000)); // Ollama not up yet
    }
  }
  log(`local AI warm-up: Ollama not reachable at ${m.url}; drafts use the offline rules until it is.`);
  return false;
}

/** One structured-output call to Ollama; the reply must match `schema` or this throws. */
export async function ollamaJson<T>(m: LocalModel, system: string, user: string, schema: z.ZodType<T>, jsonSchema: object = z.toJSONSchema(schema)): Promise<{ value: T; usage: ExtractUsage }> {
  const started = Date.now();
  let r: Response;
  try {
    r = await fetch(`${m.url.replace(/\/$/, '')}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: m.model, stream: false, think: false, format: jsonSchema,
        options: { temperature: 0 },
        keep_alive: -1, // stay loaded for good: loading the model (~40 s) takes far longer than answering
        messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      }),
      signal: AbortSignal.timeout(m.timeoutMs ?? 45_000),
    });
  } catch (e) {
    throw new ExtractError(`local model unreachable: ${String(e)}`);
  }
  const body = await r.json().catch(() => ({})) as { message?: { content?: string }; error?: string; prompt_eval_count?: number; eval_count?: number };
  if (!r.ok) throw new ExtractError(`local model error ${r.status}: ${body.error ?? ''}`);
  let raw: unknown;
  try { raw = JSON.parse(body.message?.content ?? ''); } catch { throw new ExtractError('local model output was not JSON'); }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new ExtractError('local model output did not match the format');
  return {
    value: parsed.data,
    usage: { model: m.model, inputTokens: body.prompt_eval_count ?? 0, outputTokens: body.eval_count ?? 0, ms: Date.now() - started },
  };
}

export async function localExtract(
  m: LocalModel, transcript: string, knownCustomers: NamedCustomer[], opts: { onUsage?: (u: ExtractUsage) => void } = {},
): Promise<ExtractedFields> {
  const { value, usage } = await ollamaJson(m, SYSTEM, `Known customers (id | name):\n${customerTable(knownCustomers)}\n\n<transcript>${transcript}</transcript>`, FieldsSchema, JSON_SCHEMA);
  opts.onUsage?.(usage);
  return value;
}
