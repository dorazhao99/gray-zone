/**
 * The one model call stages 1 and 2 make: a prompt in, a JSON object out.
 *
 * Plain `json_object` mode rather than a response schema, matching
 * `tempo/schemas.py::get_schema` — the prompts already describe the shape, and
 * Gemini's restrictions on `response_schema` made constrained decoding a
 * recurring source of 400s there.
 */
import { FinishReason, GoogleGenAI, ThinkingLevel } from '@google/genai';
import { errorMessage, geminiApiKey, isAuthError } from '../capture/util';
import { sleep } from '../capture/util';

export const DEFAULT_PIPELINE_MODEL = 'gemini-3-flash-preview';

export class OfflineError extends Error {}

const TRANSPORT_FAILURES = [
  'fetch failed',
  'enotfound',
  'econnreset',
  'econnrefused',
  'etimedout',
  'eai_again',
  'socket hang up',
  'network',
];

/**
 * The service could not be reached, or was too busy to answer: worth waiting
 * out. Matched narrowly, because work mistaken for this is waited on forever.
 * Gemini's errors carry the HTTP status, and their message is the JSON body
 * with its `"code"`, so a status survives being flattened to a string.
 */
export function isNetworkError(error: unknown): boolean {
  if (error instanceof OfflineError) return true;
  const status = (error as { status?: unknown } | null)?.status;
  if (typeof status === 'number') return status === 429 || status >= 500;
  const message = (
    typeof error === 'string' ? error : errorMessage(error)
  ).toLowerCase();
  return (
    /"code":\s*(429|5\d\d)\b/.test(message) ||
    TRANSPORT_FAILURES.some((pattern) => message.includes(pattern))
  );
}

/**
 * The model asked for does not exist: a typo in the model setting, or a preview
 * Google has retired. Like a rejected key it is the setup that is wrong, not the
 * work, and counting it against the work would skip everything for good.
 */
export function isModelMissing(error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status;
  if (typeof status === 'number') return status === 404;
  const message = typeof error === 'string' ? error : errorMessage(error);
  return /"code":\s*404\b/.test(message);
}

/**
 * Offline, rate-limited, or the key or model setting is wrong: nothing is wrong
 * with the work itself, so it waits and never counts toward giving up on it.
 * Anything else is about the work, and is given up on after a few tries.
 */
export function isTransient(error: unknown): boolean {
  return isNetworkError(error) || isAuthError(error) || isModelMissing(error);
}

export interface GeminiTextModelOptions {
  apiKey: string;
  model?: string;
  temperature?: number;
}

export class GeminiTextModel {
  private readonly client: GoogleGenAI;
  readonly model: string;
  private readonly temperature: number;

  static create(model?: string): GeminiTextModel | undefined {
    const apiKey = geminiApiKey();
    if (!apiKey) return undefined;
    return new GeminiTextModel({
      apiKey,
      model: model?.trim() || DEFAULT_PIPELINE_MODEL,
    });
  }

  constructor(options: GeminiTextModelOptions) {
    this.client = new GoogleGenAI({ apiKey: options.apiKey });
    this.model = options.model ?? DEFAULT_PIPELINE_MODEL;
    this.temperature = options.temperature ?? 0;
  }

  /**
   * One JSON completion, retried on transport failures with a growing pause.
   *
   * Thinking is kept low. Left at the default, the model can spend nearly the
   * whole output budget thinking about a twenty-line batch, and the JSON is
   * cut off; low thinking answers the same batch in seconds.
   * A run of failures that exhausts the attempts throws {@link OfflineError} so
   * the caller can park the work rather than drop it.
   */
  async json<T>(prompt: string, attempts = 3): Promise<T> {
    let lastError: unknown;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        const response = await this.client.models.generateContent({
          model: this.model,
          contents: prompt,
          config: {
            responseMimeType: 'application/json',
            temperature: this.temperature,
            maxOutputTokens: 16000,
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          },
        });
        if (
          response.candidates?.[0]?.finishReason === FinishReason.MAX_TOKENS
        ) {
          // Not a parse error: asking again hits the same limit, so it counts against the work at once.
          const usage = response.usageMetadata;
          throw new Error(
            `Gemini hit the output limit before the JSON closed (${usage?.thoughtsTokenCount ?? 0} thinking tokens, ${usage?.candidatesTokenCount ?? 0} output tokens)`,
          );
        }
        const text = response.text;
        if (!text) throw new Error('Gemini returned no text');
        return JSON.parse(extractJsonObject(text)) as T;
      } catch (error) {
        lastError = error;
        if (!isNetworkError(error) && !isParseError(error)) throw error;
        if (attempt < attempts) await sleep(1000 * 2 ** (attempt - 1));
      }
    }
    if (isNetworkError(lastError)) {
      throw new OfflineError(`Gemini unreachable: ${errorMessage(lastError)}`);
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }
}

function isParseError(error: unknown): boolean {
  return (
    error instanceof SyntaxError ||
    errorMessage(error).includes('returned no text')
  );
}

/** Models still fence JSON occasionally, and a stray prose preamble is common. */
export function extractJsonObject(text: string): string {
  const trimmed = text.trim();
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) return trimmed;

  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/);
  if (fenced?.[1]) return fenced[1].trim();

  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start !== -1 && end > start) return trimmed.slice(start, end + 1);
  return trimmed;
}
