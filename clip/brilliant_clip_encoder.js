/* chessKish Brilliant clip — H.264 (+ optional AAC/Opus) encoder, web only.
 *
 * Frames are handed in by the compositor with explicit timestamps, so the file
 * has a constant frame rate and a correct container duration (MediaRecorder got
 * both wrong). Audio, when the user brought a track, is encoded on the device
 * and interleaved with the video by timestamp.
 *
 * Capability policy, never a silent downgrade:
 *   - no WebCodecs            -> throw ClipUnsupported('webcodecs')
 *   - no H.264 encoder config -> throw ClipUnsupported('h264')
 *   - no audio encoder        -> the clip is written without sound and the
 *                                result says audio:'unavailable' (the caller
 *                                tells the user; nothing pretends)
 */
import { Muxer, ArrayBufferTarget } from './vendor/mp4-muxer.mjs';
import { encodeAudioBuffer, audioLabel } from './brilliant_clip_audio.js';

// High first, then Main, then Baseline. Android Chrome often only has the
// hardware Baseline profile; desktop has all three.
export const H264_LADDER = ['avc1.640028', 'avc1.4D401F', 'avc1.42E01F', 'avc1.42001E'];

export class ClipUnsupported extends Error {
  constructor(reason, detail) {
    super(detail || reason);
    this.name = 'ClipUnsupported';
    this.reason = reason; // 'webcodecs' | 'h264' | 'encode' | 'bad-record'
  }
}

export function hasWebCodecs() {
  return typeof VideoEncoder !== 'undefined' && typeof VideoFrame !== 'undefined';
}

export async function pickH264(width, height, fps, bitrate) {
  if (!hasWebCodecs()) return null;
  for (const codec of H264_LADDER) {
    try {
      const res = await VideoEncoder.isConfigSupported({
        codec, width, height, bitrate, framerate: fps, avc: { format: 'avc' },
      });
      if (res && res.supported) return codec;
    } catch (_) { /* try the next profile */ }
  }
  return null;
}

export async function capabilities(width, height, fps, bitrate) {
  const codec = await pickH264(width, height, fps, bitrate);
  return { webcodecs: hasWebCodecs(), h264: !!codec, codec };
}

/**
 * Encode a clip.
 * @param {object} o
 * @param {HTMLCanvasElement|OffscreenCanvas} o.canvas  draw target, already sized
 * @param {(t:number)=>void} o.draw  paints the frame for time t (seconds)
 * @param {number} o.duration  seconds
 * @param {number} [o.fps]
 * @param {number} [o.bitrate]
 * @param {AudioBuffer|null} [o.audio]  the user's track, already rendered to length
 * @returns {Promise<{blob:Blob, mime:string, bytes:number, duration:number, frames:number, codec:string, audio:string}>}
 */
export async function encodeClip({ canvas, draw, duration, fps = 30, bitrate = 8000000, audio = null }) {
  if (!hasWebCodecs()) throw new ClipUnsupported('webcodecs', 'This browser cannot encode video.');
  const width = canvas.width, height = canvas.height;
  const codec = await pickH264(width, height, fps, bitrate);
  if (!codec) throw new ClipUnsupported('h264', 'This browser cannot encode H.264 video.');

  // Audio first: it encodes in a fraction of the time the video takes, and its
  // chunks are then interleaved into the video loop by timestamp.
  let audioPlan = null;
  let audioState = 'none';
  if (audio) {
    const encoded = await encodeAudioBuffer(audio);
    if (encoded) {
      audioPlan = encoded;
      audioState = audioLabel(encoded.codec);
    } else {
      audioState = 'unavailable';
    }
  }

  const frameCount = Math.max(1, Math.round(duration * fps));
  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: { codec: 'avc', width, height, frameRate: fps },
    audio: audioPlan
      ? {
          codec: audioPlan.codec === 'opus' ? 'opus' : 'aac',
          sampleRate: audio.sampleRate,
          numberOfChannels: audio.numberOfChannels,
        }
      : undefined,
    fastStart: 'in-memory',
    firstTimestampBehavior: 'offset',
  });

  let failure = null;
  const encoder = new VideoEncoder({
    output: (chunk, meta) => { try { muxer.addVideoChunk(chunk, meta); } catch (e) { failure = e; } },
    error: (e) => { failure = e; },
  });
  encoder.configure({
    codec, width, height, bitrate, framerate: fps,
    avc: { format: 'avc' },
    latencyMode: 'quality',
  });

  // Audio chunks land in the file ahead of the video frame they belong with, so
  // the result is interleaved instead of one long block of each.
  let nextAudio = 0;
  const addAudioUpTo = (timeUs) => {
    if (!audioPlan) return;
    while (nextAudio < audioPlan.chunks.length && audioPlan.chunks[nextAudio].chunk.timestamp <= timeUs) {
      const { chunk, meta } = audioPlan.chunks[nextAudio++];
      try { muxer.addAudioChunk(chunk, meta); } catch (e) { failure = e; }
    }
  };

  const usPerFrame = Math.round(1e6 / fps);
  for (let i = 0; i < frameCount; i++) {
    if (failure) break;
    draw(i / fps);
    const frame = new VideoFrame(canvas, {
      timestamp: i * usPerFrame,
      duration: usPerFrame,
    });
    encoder.encode(frame, { keyFrame: i % (fps * 2) === 0 });
    frame.close();
    addAudioUpTo(i * usPerFrame);
    // Let the encoder drain so memory stays flat on phones.
    if (i % 10 === 9) {
      while (encoder.encodeQueueSize > 8) await new Promise((r) => setTimeout(r, 4));
    }
  }
  addAudioUpTo(Number.MAX_SAFE_INTEGER);
  await encoder.flush();
  encoder.close();
  if (failure) throw new ClipUnsupported('encode', String((failure && failure.message) || failure));

  muxer.finalize();
  const blob = new Blob([target.buffer], { type: 'video/mp4' });
  return {
    blob, mime: 'video/mp4', bytes: blob.size,
    duration: frameCount / fps, frames: frameCount, codec,
    audio: audioState,
  };
}
