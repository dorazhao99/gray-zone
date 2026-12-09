// Single Anthropic client + helpers. Credentials resolve from the environment
// (ANTHROPIC_API_KEY, or an `ant auth login` profile).
//
// All calls go through the beta namespace so we can opt into server-side
// refusal fallbacks ("default" routes by refusal category).
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { nativeImage } from 'electron';
import fs from 'node:fs';
import type { z } from 'zod';

let cached: Anthropic | null = null;

/**
 * Shared client, created on first use so a key saved in the app (main/secrets.ts
 * → process.env.ANTHROPIC_API_KEY) applies without a restart.
 */
export function anthropic(): Anthropic {
  return (cached ??= new Anthropic());
}

/** Drop the cached client after the key changes. */
export function resetAnthropicClient() {
  cached = null;
}

export const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface StructuredCall<S extends z.ZodType> {
  model: string;
  schema: S;
  system: string;
  content: Anthropic.Beta.BetaContentBlockParam[];
  effort?: Effort;
  maxTokens?: number;
}

export interface StructuredResult<T> {
  output: T;
  usage: Anthropic.Beta.BetaUsage;
  latencyMs: number;
}

/**
 * One-shot call whose response is parsed + validated against a zod schema.
 * Streams under the hood: the SDK refuses non-streaming requests whose
 * max_tokens implies >10 min (anything above ~21k tokens), and long calls
 * like the onboarding reduce shouldn't hold one idle HTTP response anyway.
 * finalMessage() returns the same parsed message (incl. parsed_output).
 */
export async function structured<S extends z.ZodType>(
  c: StructuredCall<S>,
): Promise<StructuredResult<z.infer<S>>> {
  const t0 = Date.now();
  const msg = await anthropic()
    .beta.messages.stream({
      model: c.model,
      max_tokens: c.maxTokens ?? 16000,
      betas: [FALLBACK_BETA],
      fallbacks: 'default',
      thinking: { type: 'adaptive' },
      output_config: {
        effort: c.effort ?? 'medium',
        format: betaZodOutputFormat(c.schema),
      },
      system: c.system,
      messages: [{ role: 'user', content: c.content }],
    })
    .finalMessage();
  if (msg.stop_reason === 'refusal') {
    throw new Error(
      `model refused (${msg.stop_details?.category ?? 'unknown'}): ${msg.stop_details?.explanation ?? ''}`,
    );
  }
  if (msg.parsed_output == null) {
    throw new Error(`no parsed output (stop_reason=${msg.stop_reason})`);
  }
  return {
    output: msg.parsed_output as z.infer<S>,
    usage: msg.usage,
    latencyMs: Date.now() - t0,
  };
}

/** Image content block from a PNG/JPEG on disk. */
/**
 * Image file as a content block. With `maxEdge`, larger images (e.g. Retina
 * window captures from the native bridge) are downscaled and sent as JPEG.
 */
export function imageBlock(
  filePath: string,
  maxEdge?: number,
): Anthropic.Beta.BetaImageBlockParam {
  if (maxEdge) {
    const img = nativeImage.createFromPath(filePath);
    const { width, height } = img.getSize();
    if (Math.max(width, height) > maxEdge) {
      const scale = maxEdge / Math.max(width, height);
      const data = img
        .resize({
          width: Math.round(width * scale),
          height: Math.round(height * scale),
          quality: 'good',
        })
        .toJPEG(85)
        .toString('base64');
      return {
        type: 'image',
        source: { type: 'base64', media_type: 'image/jpeg', data },
      };
    }
  }
  const data = fs.readFileSync(filePath).toString('base64');
  const media_type = filePath.toLowerCase().endsWith('.png')
    ? 'image/png'
    : 'image/jpeg';
  return { type: 'image', source: { type: 'base64', media_type, data } };
}

export const text = (t: string): Anthropic.Beta.BetaTextBlockParam => ({
  type: 'text',
  text: t,
});
