/* chessKish Brilliant clip — the user's own audio (web only).
 *
 * The clip ships silent unless the person exporting it picks a file from their
 * device. That file is decoded, trimmed or looped to the clip length, faded out
 * and encoded here, on the device: it is never uploaded, and nothing copyrighted
 * is ever bundled with the product.
 *
 * AAC (mp4a.40.2) is preferred, because that is what plays everywhere. Where the
 * browser has no AAC encoder (Linux Chrome, for one) Opus is used instead: a
 * valid MP4 audio track that Chrome and Android play. Which one was used is
 * reported back, never guessed.
 */

export const AUDIO_SAMPLE_RATE = 48000;
export const AUDIO_CHANNELS = 2;
export const AUDIO_BITRATE = 192000;
export const AUDIO_FADE_SECONDS = 0.45;

const AAC = 'mp4a.40.2';
const OPUS = 'opus';

/** Which audio codecs this browser can encode, in preference order. */
export async function audioCapabilities() {
  const out = { aac: false, opus: false, codec: null };
  if (typeof AudioEncoder === 'undefined') return out;
  for (const codec of [AAC, OPUS]) {
    try {
      const res = await AudioEncoder.isConfigSupported({
        codec,
        sampleRate: AUDIO_SAMPLE_RATE,
        numberOfChannels: AUDIO_CHANNELS,
        bitrate: AUDIO_BITRATE,
      });
      if (res && res.supported) {
        out[codec === AAC ? 'aac' : 'opus'] = true;
        if (!out.codec) out.codec = codec;
      }
    } catch (_) { /* codec not known to this build */ }
  }
  return out;
}

/**
 * Decode the picked file and render it to exactly the clip's length.
 *
 * Shorter than the clip: looped. Longer: the first `duration` seconds. The last
 * AUDIO_FADE_SECONDS always fade to silence, so the clip never ends on a cut.
 * Returns null when the bytes are not audio this browser can decode; the caller
 * then exports silently and says so.
 */
export async function prepareAudio(bytes, duration, { fade = AUDIO_FADE_SECONDS } = {}) {
  if (!bytes || !(duration > 0)) return null;
  let decoded = null;
  const Ctx = window.AudioContext || window.webkitAudioContext;
  const ctx = new Ctx();
  try {
    decoded = await ctx.decodeAudioData(
      bytes instanceof ArrayBuffer ? bytes.slice(0) : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    );
  } catch (_) {
    decoded = null;
  } finally {
    try { await ctx.close(); } catch (_) {}
  }
  if (!decoded || decoded.length === 0) return null;

  const frames = Math.max(1, Math.round(duration * AUDIO_SAMPLE_RATE));
  const off = new OfflineAudioContext(AUDIO_CHANNELS, frames, AUDIO_SAMPLE_RATE);
  const source = off.createBufferSource();
  source.buffer = decoded;
  source.loop = decoded.duration < duration;
  source.loopStart = 0;
  source.loopEnd = decoded.duration;

  const gain = off.createGain();
  const fadeStart = Math.max(0, duration - Math.max(0.05, Math.min(fade, duration)));
  gain.gain.setValueAtTime(1, 0);
  gain.gain.setValueAtTime(1, fadeStart);
  gain.gain.linearRampToValueAtTime(0, duration);

  source.connect(gain);
  gain.connect(off.destination);
  source.start(0);
  source.stop(duration);
  return await off.startRendering();
}

/**
 * Encode a rendered AudioBuffer with the best codec available.
 * Returns {codec, chunks:[{chunk, meta}]} or null when no encoder exists.
 */
export async function encodeAudioBuffer(buffer, { bitrate = AUDIO_BITRATE } = {}) {
  const caps = await audioCapabilities();
  if (!caps.codec) return null;

  const chunks = [];
  let failure = null;
  const encoder = new AudioEncoder({
    output: (chunk, meta) => chunks.push({ chunk, meta }),
    error: (e) => { failure = e; },
  });
  encoder.configure({
    codec: caps.codec,
    sampleRate: buffer.sampleRate,
    numberOfChannels: buffer.numberOfChannels,
    bitrate,
  });

  const channels = buffer.numberOfChannels;
  const planes = [];
  for (let c = 0; c < channels; c++) planes.push(buffer.getChannelData(c));
  const block = 4096;
  for (let i = 0; i < buffer.length; i += block) {
    if (failure) break;
    const n = Math.min(block, buffer.length - i);
    const data = new Float32Array(n * channels);
    for (let c = 0; c < channels; c++) {
      data.set(planes[c].subarray(i, i + n), c * n);
    }
    const audioData = new AudioData({
      format: 'f32-planar',
      sampleRate: buffer.sampleRate,
      numberOfFrames: n,
      numberOfChannels: channels,
      timestamp: Math.round((i * 1e6) / buffer.sampleRate),
      data,
    });
    encoder.encode(audioData);
    audioData.close();
  }
  await encoder.flush();
  encoder.close();
  if (failure) return null;
  return { codec: caps.codec, chunks };
}

/** 'aac' | 'opus' for the report back to the app. */
export function audioLabel(codec) {
  return codec === AAC ? 'aac' : codec === OPUS ? 'opus' : 'none';
}
