/* chessKish Brilliant clip — record to MP4, one entry point.
 *
 * Shared by the shipping host page and by the offline harness, so the bytes the
 * harness verifies come from exactly the code the app runs.
 */
import { CLIP, makeDrawer, timelineFor } from './brilliant_clip_compositor.js';
import { encodeClip, capabilities, ClipUnsupported } from './brilliant_clip_encoder.js';
import { prepareAudio } from './brilliant_clip_audio.js';

function toBytes(value) {
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (typeof value === 'string') {
    // Dart sends binary as base64 inside the record JSON.
    const bin = atob(value);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  throw new ClipUnsupported('bad-record', 'Binary data must be bytes or base64.');
}

async function decodeImage(value) {
  const bytes = toBytes(value);
  return await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
}

export async function clipCapabilities(width = CLIP.W, height = CLIP.H) {
  return await capabilities(width, height, CLIP.FPS, 8000000);
}

/**
 * @param {object} record
 *   game, brilliant, frames[bytes|base64], content{x,y,w,h}, base{x,y,w,h},
 *   beat{name, avatar?}, audio{data, mime, name}?, timing?
 * @param {HTMLCanvasElement} canvas
 */
export async function buildClip(record, canvas) {
  if (!record || !Array.isArray(record.frames) || record.frames.length === 0) {
    throw new ClipUnsupported('bad-record', 'The clip needs at least one captured position.');
  }
  const content = record.content;
  const base = record.base || content;
  if (!content || !(content.w > 0) || !(content.h > 0)) {
    throw new ClipUnsupported('bad-record', 'The clip needs a content window.');
  }
  canvas.width = CLIP.W;
  canvas.height = CLIP.H;

  const bitmaps = [];
  for (const f of record.frames) bitmaps.push(await decodeImage(f));
  let avatar = null;
  if (record.beat && record.beat.avatar) {
    try { avatar = await decodeImage(record.beat.avatar); } catch (_) { avatar = null; }
  }

  const { draw, timeline } = makeDrawer({
    canvas,
    frames: bitmaps,
    content,
    base,
    beat: { name: (record.beat && record.beat.name) || '', avatar },
    timing: record.timing,
  });

  // The user's own track, if they picked one. A file this browser cannot decode
  // is not a failed export: the clip is written silently and the caller says so.
  let audioBuffer = null;
  let audioState = 'none';
  if (record.audio && record.audio.data) {
    try {
      audioBuffer = await prepareAudio(toBytes(record.audio.data), timeline.duration);
      if (!audioBuffer) audioState = 'decode-failed';
    } catch (_) {
      audioBuffer = null;
      audioState = 'decode-failed';
    }
  }

  try {
    const out = await encodeClip({
      canvas, draw, duration: timeline.duration, fps: CLIP.FPS, bitrate: 8000000,
      audio: audioBuffer,
    });
    const audio = audioBuffer ? out.audio : audioState;
    return { ...out, audio, positions: bitmaps.length, timeline: timeline.duration };
  } finally {
    for (const b of bitmaps) { try { b.close(); } catch (_) {} }
    if (avatar) { try { avatar.close(); } catch (_) {} }
  }
}

/** What the clip would use, so the app can warn before a long encode. */
export async function clipAudioCapabilities() {
  const mod = await import('./brilliant_clip_audio.js');
  return await mod.audioCapabilities();
}
