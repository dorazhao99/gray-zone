// Voice context during onboarding: keep the WAV locally, transcribe with Gemini.
import { GoogleGenAI } from '@google/genai';
import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { ContextRecording } from '../../shared/types';
import { geminiApiKey } from '../capture/util';
import { getConfig } from '../config';

export async function transcribeRecording(
  project: string,
  wav: ArrayBuffer,
): Promise<ContextRecording> {
  const dir = path.join(app.getPath('userData'), 'onboarding-audio');
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const safe = project.replace(/[^\p{L}\p{N}_-]+/gu, '-').slice(0, 60);
  const file = path.join(dir, `${safe}-${stamp}.wav`);
  const bytes = Buffer.from(wav);
  fs.writeFileSync(file, bytes);

  const apiKey = geminiApiKey();
  if (!apiKey)
    throw new Error(
      `Add a Gemini API key to transcribe, or type instead (audio saved to ${file}).`,
    );
  const res = await new GoogleGenAI({ apiKey }).models.generateContent({
    model: getConfig().activity.pipelineModel,
    contents: [
      {
        role: 'user',
        parts: [
          {
            inlineData: {
              mimeType: 'audio/wav',
              data: bytes.toString('base64'),
            },
          },
          {
            text: 'Transcribe this recording verbatim. Output only the transcript, with no commentary.',
          },
        ],
      },
    ],
  });
  return { path: file, transcript: (res.text ?? '').trim() };
}
