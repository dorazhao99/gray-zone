// API keys entered in the app (onboarding / Status), as an alternative to
// app/.env. Stored encrypted with Electron safeStorage (macOS Keychain) in
// userData/secrets.json and exported into process.env at startup, so every
// existing reader (Anthropic SDK, capture/util.geminiApiKey) picks them up.
// A key saved in the app takes precedence over .env. Plain keys never go to
// the renderer: it only gets a masked hint.
import Anthropic from '@anthropic-ai/sdk';
import { GoogleGenAI } from '@google/genai';
import { app, safeStorage } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { ApiKeyName, ApiKeyStatus } from '../shared/types';
import { geminiApiKey } from './capture/util';
import { resetAnthropicClient } from './llm/client';

const ENV: Record<ApiKeyName, string> = {
  anthropic: 'ANTHROPIC_API_KEY',
  gemini: 'GEMINI_API_KEY',
};

/** Env values present before we touched anything (shell / .env). */
const fromEnv: Partial<Record<ApiKeyName, string>> = {};
const stored: Partial<Record<ApiKeyName, string>> = {};

const file = () => path.join(app.getPath('userData'), 'secrets.json');

/** Call once after app 'ready' and before any client is created. */
export function loadSecrets() {
  fromEnv.anthropic = process.env.ANTHROPIC_API_KEY?.trim() || undefined;
  fromEnv.gemini = geminiApiKey();
  let saved: Partial<Record<ApiKeyName, string>> = {};
  try {
    saved = JSON.parse(fs.readFileSync(file(), 'utf8'));
  } catch {
    return; // nothing saved yet
  }
  for (const name of Object.keys(ENV) as ApiKeyName[]) {
    if (!saved[name]) continue;
    try {
      stored[name] = safeStorage.decryptString(
        Buffer.from(saved[name]!, 'base64'),
      );
      process.env[ENV[name]] = stored[name];
    } catch (err) {
      console.error(`secrets: could not decrypt ${name} key`, err);
    }
  }
}

export function keyStatus(): Record<ApiKeyName, ApiKeyStatus> {
  const one = (name: ApiKeyName): ApiKeyStatus => {
    const key = stored[name] ?? fromEnv[name];
    return {
      source: stored[name] ? 'app' : fromEnv[name] ? 'env' : 'none',
      hint: key ? `…${key.slice(-4)}` : null,
    };
  };
  return { anthropic: one('anthropic'), gemini: one('gemini') };
}

/** Save (or with null, remove) a key, then check it with a cheap API call. */
export async function setApiKey(
  name: ApiKeyName,
  value: string | null,
): Promise<{ status: Record<ApiKeyName, ApiKeyStatus>; error: string | null }> {
  const key = value?.trim() || null;
  if (key && !safeStorage.isEncryptionAvailable())
    return {
      status: keyStatus(),
      error: 'Encrypted storage is not available on this system.',
    };

  if (key) {
    stored[name] = key;
    process.env[ENV[name]] = key;
  } else {
    delete stored[name];
    if (fromEnv[name]) process.env[ENV[name]] = fromEnv[name];
    else delete process.env[ENV[name]];
  }
  persist();
  if (name === 'anthropic') resetAnthropicClient();

  const current = stored[name] ?? fromEnv[name];
  const error = current ? await testKey(name, current) : null;
  return { status: keyStatus(), error };
}

function persist() {
  const out: Partial<Record<ApiKeyName, string>> = {};
  for (const [name, key] of Object.entries(stored) as [ApiKeyName, string][])
    out[name] = safeStorage.encryptString(key).toString('base64');
  fs.writeFileSync(file(), JSON.stringify(out, null, 2), { mode: 0o600 });
}

async function testKey(name: ApiKeyName, key: string): Promise<string | null> {
  try {
    if (name === 'anthropic')
      await new Anthropic({ apiKey: key }).models.list({ limit: 1 });
    else
      await new GoogleGenAI({ apiKey: key }).models.list({
        config: { pageSize: 1 },
      });
    return null;
  } catch (err) {
    const msg = (err as Error).message ?? String(err);
    return `Saved, but the key didn't work: ${msg.slice(0, 200)}`;
  }
}
