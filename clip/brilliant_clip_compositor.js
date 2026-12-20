/* chessKish Brilliant clip — compositor (web only).
 *
 * The board pixels are the app's own: each position was captured from the live
 * Game Review board by the Dart side (RepaintBoundary), so nothing here redraws
 * a board, a piece, a badge, the eval bar or the clock row. This file only
 *   - picks the square window that holds the eval bar, the board and the clock row,
 *   - eases one continuous camera over the whole clip (no per-segment zoom, no
 *     reset, no shake),
 *   - composites the opening beat (avatar + name) over the first hold,
 * and hands each finished frame to the encoder.
 */
export const CLIP = { W: 1080, H: 1080, FPS: 30 };

// Approved shape: beat, two plies before the Brilliant, the Brilliant (longest),
// two plies after. Seconds.
export const DEFAULT_TIMING = { beat: 2.2, holds: [1.8, 1.6, 2.2, 1.2, 1.0] };
export const BRILLIANT_INDEX = 2;

const PANEL = {
  w: 620, h: 230, radius: 34,
  fill: 'rgba(245,240,232,0.95)',
  stroke: 'rgba(153,125,181,1)',
  strokeWidth: 3,
  ring: 'rgb(138,90,50)',
  ringWidth: 6,
  avatarR: 68,
  pad: 46,
  nameColor: 'rgb(58,42,30)',
  nameFont: '700 66px system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", sans-serif',
};
const DIM = 0.43; // how far the board is knocked back under the beat

function smoothstep(x) {
  const t = Math.max(0, Math.min(1, x));
  return t * t * (3 - 2 * t);
}

export function timelineFor(frameCount, timing) {
  const t = { ...DEFAULT_TIMING, ...(timing || {}) };
  const holds = Array.isArray(t.holds) ? t.holds.slice(0, frameCount) : [];
  while (holds.length < frameCount) holds.push(1.0);
  // The beat plays over the first position, before its own hold starts, so the
  // first segment is beat + holds[0] long. Every other segment is its hold.
  const beat = Math.max(0, Number(t.beat) || 0);
  const segments = [];
  let at = 0;
  for (let i = 0; i < frameCount; i++) {
    const dur = Math.max(0.2, holds[i]) + (i === 0 ? beat : 0);
    segments.push({ index: i, start: at, end: at + dur });
    at += dur;
  }
  return { segments, duration: at, beat };
}

/** Which captured position is on screen at time t, and whether the beat covers it. */
export function frameAt(timeline, t) {
  const segs = timeline.segments;
  for (let i = 0; i < segs.length; i++) {
    if (t < segs[i].end || i === segs.length - 1) {
      return { index: segs[i].index, beat: t < timeline.beat };
    }
  }
  return { index: 0, beat: false };
}

/**
 * The square window shown at time t, in frame pixels.
 *
 * `content` is what must never be cut (eval bar, board, clock row); `base` is
 * the outermost framing the capture allows (content plus margin). The camera
 * starts at the tightest window that still holds all of `content` and eases out
 * to the whole `base`, so the pull-back is one continuous move and no part of
 * the content ever leaves the frame.
 */
export function windowAt(content, base, t, duration) {
  const need = Math.max(content.w, content.h);
  const room = Math.min(base.w, base.h);
  const zMax = Math.min(1.03, room / need); // never tighter than 3%
  const z = zMax - (zMax - 1) * smoothstep(duration > 0 ? t / duration : 1);
  const s = room / z;
  const cx = content.x + content.w / 2;
  const cy = content.y + content.h / 2;
  let x = cx - s / 2;
  let y = cy - s / 2;
  x = Math.min(Math.max(x, base.x), base.x + base.w - s);
  y = Math.min(Math.max(y, base.y), base.y + base.h - s);
  return { x, y, s, z };
}

function roundedRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(x, y, w, h, r);
  } else {
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }
}

function drawBeat(ctx, { avatar, name }, W, H) {
  ctx.save();
  ctx.fillStyle = `rgba(0,0,0,${DIM})`;
  ctx.fillRect(0, 0, W, H);

  const hasAvatar = !!avatar;
  const label = (name || '').trim();
  ctx.font = PANEL.nameFont;
  const textW = label ? ctx.measureText(label).width : 0;
  const inner = hasAvatar ? PANEL.pad + PANEL.avatarR * 2 + PANEL.ringWidth + 26 : PANEL.pad;
  const pw = Math.max(240, Math.min(PANEL.w, inner + textW + PANEL.pad));
  const ph = PANEL.h;
  const px = (W - pw) / 2;
  const py = (H - ph) / 2;

  ctx.shadowColor = 'rgba(40,28,18,0.18)';
  ctx.shadowBlur = 24;
  ctx.shadowOffsetY = 8;
  roundedRect(ctx, px, py, pw, ph, PANEL.radius);
  ctx.fillStyle = PANEL.fill;
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.lineWidth = PANEL.strokeWidth;
  ctx.strokeStyle = PANEL.stroke;
  ctx.stroke();

  if (hasAvatar) {
    const cx = px + PANEL.pad + PANEL.avatarR + PANEL.ringWidth;
    const cy = py + ph / 2;
    const r = PANEL.avatarR;
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.closePath();
    ctx.clip();
    const ar = avatar.width / avatar.height;
    let dw = r * 2, dh = r * 2, dx = cx - r, dy = cy - r;
    if (ar > 1) { dw = r * 2 * ar; dx = cx - dw / 2; } else { dh = (r * 2) / ar; dy = cy - dh / 2; }
    ctx.drawImage(avatar, dx, dy, dw, dh);
    ctx.restore();
    ctx.beginPath();
    ctx.arc(cx, cy, r + PANEL.ringWidth / 2, 0, Math.PI * 2);
    ctx.lineWidth = PANEL.ringWidth;
    ctx.strokeStyle = PANEL.ring;
    ctx.stroke();
  }

  if (label) {
    ctx.font = PANEL.nameFont;
    ctx.fillStyle = PANEL.nameColor;
    ctx.textAlign = hasAvatar ? 'left' : 'center';
    ctx.textBaseline = 'middle';
    const tx = hasAvatar ? px + inner : px + pw / 2;
    ctx.fillText(label, tx, py + ph / 2 + 2);
  }
  ctx.restore();
}

/**
 * Build a draw(t) callback for a record.
 * @param {object} o
 * @param {HTMLCanvasElement|OffscreenCanvas} o.canvas
 * @param {Array<ImageBitmap|HTMLImageElement>} o.frames  positions, B-2 .. B+2
 * @param {{x:number,y:number,w:number,h:number}} o.content  must-never-cut window, frame px
 * @param {{x:number,y:number,w:number,h:number}} o.base     outermost framing, frame px
 * @param {{name:string, avatar:(ImageBitmap|null)}} o.beat
 * @param {object} [o.timing]
 */
export function makeDrawer({ canvas, frames, content, base, beat, timing }) {
  const ctx = canvas.getContext('2d', { alpha: false });
  const tl = timelineFor(frames.length, timing);
  const W = canvas.width, H = canvas.height;

  const draw = (t) => {
    const { index, beat: showBeat } = frameAt(tl, t);
    const bitmap = frames[Math.min(index, frames.length - 1)];
    const win = windowAt(content, base, t, tl.duration);
    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, W, H);
    ctx.drawImage(bitmap, win.x, win.y, win.s, win.s, 0, 0, W, H);
    ctx.restore();
    if (showBeat) drawBeat(ctx, beat, W, H);
  };
  return { draw, timeline: tl };
}
