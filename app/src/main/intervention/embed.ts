// Embeddings of observation windows (their stage-1 operations) for the dwell
// trigger's same-task check. Gemini embedding API (not a generation call); each
// window is embedded once and cached in window_embeddings.
import { GoogleGenAI } from '@google/genai';
import { geminiApiKey } from '../capture/util';
import { getConfig } from '../config';
import * as activity from '../db/activity';
import type { WindowOps } from '../db/activity';

const DIM = 768;
let client: GoogleGenAI | null = null;
let clientKey: string | undefined;

function gemini(): GoogleGenAI {
  const key = geminiApiKey();
  if (!key) throw new Error('GEMINI_API_KEY is not set');
  if (!client || key !== clientKey) {
    client = new GoogleGenAI({ apiKey: key });
    clientKey = key;
  }
  return client;
}

/** Embedding per window id: cached ones from SQLite, the rest in one call. */
export async function embedWindows(
  rows: WindowOps[],
): Promise<Map<string, Float32Array>> {
  const model = getConfig().policy.dwell.embeddingModel;
  const out = activity.getWindowEmbeddings(
    rows.map((r) => r.id),
    model,
  );
  const missing = rows.filter((r) => !out.has(r.id));
  if (!missing.length) return out;

  const resp = await gemini().models.embedContent({
    model,
    contents: missing.map((r) => r.ops),
    config: { taskType: 'SEMANTIC_SIMILARITY', outputDimensionality: DIM },
  });
  const embs = resp.embeddings ?? [];
  if (embs.length !== missing.length) {
    throw new Error(
      `embedding: expected ${missing.length} vectors, got ${embs.length}`,
    );
  }
  missing.forEach((r, i) => {
    const values = embs[i].values;
    if (!values?.length) throw new Error(`embedding: empty vector for ${r.id}`);
    const vec = Float32Array.from(values);
    activity.insertWindowEmbedding(r.id, model, vec);
    out.set(r.id, vec);
  });
  return out;
}

export function cosine(a: Float32Array, b: Float32Array): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}
