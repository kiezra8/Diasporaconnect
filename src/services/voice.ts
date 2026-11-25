// Records what the person says until they stop talking, as a small WAV (works in every browser).
export interface Listener { result: Promise<string | null>; finish: () => void; cancel: () => void }
const RATE = 16000;
const MAX_SECONDS = 60;
const QUIET_MS = 1600;

function wav(samples: Float32Array): string {
  const b = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(b);
  const str = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + samples.length * 2, true); str(8, 'WAVEfmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, RATE, true);
  v.setUint32(28, RATE * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, samples[i])) * 0x7fff, true);
  const bytes = new Uint8Array(b);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** null = nothing was said. */
export async function listen(): Promise<Listener> {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') throw new Error('Speaking does not work in this browser.');
  let stream: MediaStream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); } catch { throw new Error('Allow the microphone to speak to the advisor.'); }
  const ctx = new AudioContext();
  const meter = ctx.createAnalyser();
  meter.fftSize = 1024;
  ctx.createMediaStreamSource(stream).connect(meter);
  const level = new Float32Array(meter.fftSize);
  const type = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'].find(t => MediaRecorder.isTypeSupported(t));
  const rec = new MediaRecorder(stream, type ? { mimeType: type } : {});
  const chunks: Blob[] = [];
  let heard = false, dropped = false, lastLoud = Date.now(), noise = 0.01;
  const began = Date.now();
  rec.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };

  const timer = setInterval(() => {
    meter.getFloatTimeDomainData(level);
    const loud = Math.sqrt(level.reduce((s, x) => s + x * x, 0) / level.length);
    const now = Date.now();
    if (now - began < 300) noise = Math.max(0.005, Math.min(0.03, loud)); // the room itself
    else if (loud > Math.max(0.015, noise * 2)) { heard = true; lastLoud = now; }
    window.dispatchEvent(new Event('dc_activity'));
    if (now - began > MAX_SECONDS * 1000 || (heard && now - lastLoud > QUIET_MS) || (!heard && now - began > 10000)) finish();
  }, 100);

  const result = new Promise<string | null>((res, rej) => {
    rec.onstop = async () => {
      try {
        if (dropped || !heard || !chunks.length) return res(null);
        const audio = await ctx.decodeAudioData(await new Blob(chunks, { type: rec.mimeType }).arrayBuffer());
        const off = new OfflineAudioContext(1, Math.ceil(audio.duration * RATE), RATE);
        const src = off.createBufferSource();
        src.buffer = audio; src.connect(off.destination); src.start();
        res(wav((await off.startRendering()).getChannelData(0)));
      } catch { rej(new Error('The recording could not be read.')); } finally { ctx.close().catch(() => {}); }
    };
  });
  function finish() {
    clearInterval(timer);
    if (rec.state !== 'inactive') rec.stop();
    stream.getTracks().forEach(t => t.stop());
  }
  rec.start();
  return { result, finish: () => { heard = true; finish(); }, cancel: () => { dropped = true; finish(); } };
}
