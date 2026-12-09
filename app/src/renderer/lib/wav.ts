// Microphone capture → 16 kHz mono 16-bit WAV, ported from
// elicitation/index.html (Gemini accepts WAV; MediaRecorder's webm it does not).

export interface Recorder {
  stop(): Promise<ArrayBuffer>;
}

export async function startRecording(rate = 16000): Promise<Recorder> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const ctx = new AudioContext();
  const src = ctx.createMediaStreamSource(stream);
  const proc = ctx.createScriptProcessor(4096, 1, 1);
  const chunks: Float32Array[] = [];
  proc.onaudioprocess = (e) =>
    chunks.push(new Float32Array(e.inputBuffer.getChannelData(0)));
  src.connect(proc);
  proc.connect(ctx.destination);
  return {
    async stop() {
      proc.disconnect();
      src.disconnect();
      stream.getTracks().forEach((t) => t.stop());
      const from = ctx.sampleRate;
      await ctx.close();
      return encodeWav(downsample(chunks, from, rate), rate);
    },
  };
}

function downsample(chunks: Float32Array[], from: number, to: number) {
  const n = chunks.reduce((a, c) => a + c.length, 0);
  const all = new Float32Array(n);
  let o = 0;
  for (const c of chunks) {
    all.set(c, o);
    o += c.length;
  }
  const out = new Float32Array(Math.floor((n * to) / from));
  for (let k = 0; k < out.length; k++) {
    const x = (k * from) / to;
    const j = Math.floor(x);
    const f = x - j;
    out[k] = all[j] * (1 - f) + (all[j + 1] ?? all[j]) * f;
  }
  return out;
}

function encodeWav(samples: Float32Array, rate: number): ArrayBuffer {
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buf);
  const str = (o: number, s: string) =>
    [...s].forEach((c, k) => v.setUint8(o + k, c.charCodeAt(0)));
  str(0, 'RIFF');
  v.setUint32(4, 36 + samples.length * 2, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, 'data');
  v.setUint32(40, samples.length * 2, true);
  samples.forEach((s, k) =>
    v.setInt16(44 + k * 2, Math.max(-1, Math.min(1, s)) * 32767, true),
  );
  return buf;
}
