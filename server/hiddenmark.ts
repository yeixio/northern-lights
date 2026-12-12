import { createHash } from "node:crypto";

// A watermark nobody can see: 48 bits (which site, which photo, and a check
// sum) hidden in the photo's light and shade, where JPEG and WebP keep it.
//
// The photo is looked at as a small grey picture of about 1000 blocks of
// 8 x 8 pixels, shaped like the photo. In each block, seven middle-frequency
// DCT coefficients are nudged together so they point one way (a 1) or the
// other (a 0). Every bit is carried by about 21 blocks scattered across the
// photo, and reading it back takes their majority. Busy blocks are nudged
// more than flat ones, where a change would show. The change is worked out on
// the small picture and stretched over the full photo, so it is smooth.
//
// It survives resizing, recompression and screenshots of the whole photo.
// Cropping moves the blocks, so a cropped photo usually can't be read; nor
// can one that was squashed, heavily edited or redrawn. Very smooth pictures
// (illustrations, a clear sky) have little texture to hide it in, so there it
// is faint and may not be readable.

const B = 8;
/** About how many blocks a photo is cut into. */
const BLOCK_COUNT = 1024;
const BITS = 48;
/** The middle-frequency DCT coefficients (row, column) that carry the mark. */
const BAND: [number, number][] = [[1, 2], [2, 1], [2, 2], [1, 3], [3, 1], [3, 2], [2, 3]];
const NORM = Math.sqrt(BAND.length);
/** Where each block's mark should end up: + for a 1, - for a 0. */
const TARGET = 20;
/** The most a block may change: a little in flat blocks, where it would show, more in busy ones. */
const CAP_FLAT = 1;
const CAP_PER_TEXTURE = 6;
const CAP_MAX = 24;
/** Photos smaller than this on their short side are left alone: too few pixels to hide anything. */
export const MIN_MARK_SIDE = 160;

type Sharp = typeof import("sharp").default;

// ---- the 8 x 8 DCT -------------------------------------------------------------

const COS = Array.from({ length: B }, (_, k) => Array.from({ length: B }, (_, n) => Math.cos(((2 * n + 1) * k * Math.PI) / (2 * B))));
const ALPHA = Array.from({ length: B }, (_, k) => (k === 0 ? Math.sqrt(1 / B) : Math.sqrt(2 / B)));

function dct(block: Float64Array) {
  const out = new Float64Array(B * B);
  for (let u = 0; u < B; u++) {
    for (let v = 0; v < B; v++) {
      let s = 0;
      for (let x = 0; x < B; x++) for (let y = 0; y < B; y++) s += block[x * B + y] * COS[u][x] * COS[v][y];
      out[u * B + v] = ALPHA[u] * ALPHA[v] * s;
    }
  }
  return out;
}

/** The pixels that one step of coefficient (u, v) makes. */
const basis = (u: number, v: number) => {
  const out = new Float64Array(B * B);
  for (let x = 0; x < B; x++) for (let y = 0; y < B; y++) out[x * B + y] = ALPHA[u] * ALPHA[v] * COS[u][x] * COS[v][y];
  return out;
};
const BAND_BASIS = BAND.map(([u, v]) => basis(u, v));

// ---- the grid ------------------------------------------------------------------

interface Grid {
  /** Blocks across and down. */
  across: number;
  down: number;
  /** Block i carries bit order[i], each coefficient pushed up or down as flip[i] says, so no pattern shows. */
  order: number[];
  flip: number[][];
}

const grids = new Map<string, Grid>();

/** The grid for a photo of this shape. It depends only on the shape, so the reader finds the same one. */
function gridFor(width: number, height: number): Grid {
  const down = Math.max(4, Math.round(Math.sqrt((BLOCK_COUNT * height) / width)));
  const across = Math.max(4, Math.round(BLOCK_COUNT / down));
  const id = `${across}x${down}`;
  let grid = grids.get(id);
  if (grid) return grid;
  let seed = 0x6e6c6d6b ^ (across * 65_537 + down); // fixed, so every site reads every other site's marks the same way
  const rand = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const count = across * down;
  const order = Array.from({ length: count }, (_, i) => i % BITS);
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  grid = { across, down, order, flip: Array.from({ length: count }, () => BAND.map(() => (rand() < 0.5 ? -1 : 1))) };
  if (grids.size > 50) grids.clear();
  grids.set(id, grid);
  return grid;
}

// ---- the 48 bits ---------------------------------------------------------------

export interface Mark {
  /** Which site, 12 bits, from the site's own random number. */
  site: number;
  /** Which photo, 24 bits, see photoMark. */
  photo: number;
}

/** The 24 bits that stand for a stored photo. */
export const photoMark = (key: string) => createHash("sha256").update(key).digest().readUIntBE(0, 3);

/** A 12-bit check sum, so a photo without a mark doesn't read as one. */
function check(value: number) {
  const h = createHash("sha256").update(`nl-mark:${value}`).digest();
  return ((h[0] << 4) | (h[1] >> 4)) & 0xfff;
}

const bitsOf = (value: number, n: number) => Array.from({ length: n }, (_, i) => Math.floor(value / 2 ** (n - 1 - i)) % 2);
const valueOf = (bits: number[]) => bits.reduce((a, b) => a * 2 + b, 0);

function toBits({ site, photo }: Mark) {
  const value = (site & 0xfff) * 2 ** 24 + (photo & 0xffffff);
  return [...bitsOf(value, 36), ...bitsOf(check(value), 12)];
}

function fromBits(bits: number[]): Mark | null {
  const value = valueOf(bits.slice(0, 36));
  if (check(value) !== valueOf(bits.slice(36))) return null;
  return { site: Math.floor(value / 2 ** 24), photo: value % 2 ** 24 };
}

// ---- hiding and finding --------------------------------------------------------

/** The photo as a small grey picture on its grid, one byte a pixel. */
async function grey(input: import("sharp").Sharp, grid: Grid) {
  return input.greyscale().resize(grid.across * B, grid.down * B, { fit: "fill", kernel: "cubic" }).extractChannel(0).raw().toBuffer();
}

function block(g: Uint8Array, grid: Grid, i: number) {
  const W = grid.across * B, bx = i % grid.across, by = Math.floor(i / grid.across);
  const out = new Float64Array(B * B);
  for (let x = 0; x < B; x++) for (let y = 0; y < B; y++) out[x * B + y] = g[(by * B + x) * W + bx * B + y];
  return out;
}

/** A block's mark: its band coefficients, signed by the grid's flips, added up. */
function project(c: Float64Array, flip: number[]) {
  let r = 0;
  for (let k = 0; k < BAND.length; k++) r += flip[k] * c[BAND[k][0] * B + BAND[k][1]];
  return r / NORM;
}

/**
 * How busy a block is: the strength of its finer detail. Smooth gradients,
 * like a sky, count as flat even though their light changes.
 */
function texture(c: Float64Array) {
  let sum = 0, n = 0;
  for (let u = 0; u < B; u++) {
    for (let v = 0; v < B; v++) {
      if (u + v < 3) continue;
      sum += c[u * B + v] ** 2;
      n++;
    }
  }
  return Math.sqrt(sum / n);
}

/** Can a photo this size carry a mark? */
export const canMark = (width: number, height: number) => Math.min(width, height) >= MIN_MARK_SIDE;

/**
 * Hides the mark in raw pixels (as sharp gives them, 3 or 4 channels) and
 * returns the new pixels. Alpha is left as it is.
 */
export async function hideMark(sharp: Sharp, pixels: Buffer, info: { width: number; height: number; channels: number }, mark: Mark) {
  const raw = { width: info.width, height: info.height, channels: info.channels as 3 | 4 };
  const grid = gridFor(info.width, info.height);
  const count = grid.across * grid.down;
  const bits = toBits(mark);
  let out = Buffer.from(pixels);
  const used = new Float64Array(count); // how far each block has moved so far
  // Stretching and rounding lose some of each change, so it is measured again and topped up.
  for (let pass = 0; pass < 2; pass++) {
    const g = await grey(sharp(out, { raw }).removeAlpha(), grid);
    const W = grid.across * B;
    const delta = new Float64Array(W * grid.down * B);
    for (let i = 0; i < count; i++) {
      const c = dct(block(g, grid, i));
      const want = bits[grid.order[i]] ? 1 : -1;
      const now = project(c, grid.flip[i]);
      if (want * now >= TARGET) continue;
      // Texture hides the change: busy blocks may move further than flat ones.
      const busy = texture(c);
      const room = Math.min(CAP_MAX, CAP_FLAT + CAP_PER_TEXTURE * busy) - used[i];
      if (room <= 0) continue;
      const step = Math.min(room, TARGET - want * now);
      used[i] += step;
      const bx = i % grid.across, by = Math.floor(i / grid.across);
      for (let x = 0; x < B; x++) {
        for (let y = 0; y < B; y++) {
          let d = 0;
          for (let k = 0; k < BAND.length; k++) d += grid.flip[i][k] * BAND_BASIS[k][x * B + y];
          delta[(by * B + x) * W + bx * B + y] = (want * step * d) / NORM;
        }
      }
    }
    out = await addDelta(sharp, out, info, delta, W, grid.down * B);
  }
  return out;
}

/** Adds a change worked out on the grid, stretched to the photo's size, to every colour channel. */
async function addDelta(sharp: Sharp, pixels: Buffer, info: { width: number; height: number; channels: number }, delta: Float64Array, w: number, h: number) {
  // Kept as bytes around 128 at 4 steps a level, so the stretching keeps the fine steps.
  const bytes = Buffer.alloc(w * h);
  for (let i = 0; i < delta.length; i++) bytes[i] = Math.max(0, Math.min(255, Math.round(128 + delta[i] * 4)));
  const big = await sharp(bytes, { raw: { width: w, height: h, channels: 1 } })
    .resize(info.width, info.height, { fit: "fill", kernel: "cubic" }).extractChannel(0).raw().toBuffer();
  const out = Buffer.from(pixels);
  const colours = Math.min(3, info.channels);
  for (let p = 0, q = 0; q < big.length; p += info.channels, q++) {
    const d = (big[q] - 128) / 4;
    if (d === 0) continue;
    for (let ch = 0; ch < colours; ch++) out[p + ch] = Math.max(0, Math.min(255, Math.round(out[p + ch] + d)));
  }
  return out;
}

/**
 * Reads a hidden mark from any photo file. `confidence` is the share of
 * blocks that agree with the result, from about 0.5 (nothing there) to 1.
 */
export async function findMark(sharp: Sharp, file: Buffer): Promise<{ mark: Mark | null; confidence: number }> {
  const img = sharp(file, { failOn: "none" }).rotate();
  const { width = 0, height = 0, orientation = 1 } = await sharp(file, { failOn: "none" }).metadata();
  const [w, h] = orientation >= 5 ? [height, width] : [width, height];
  if (!canMark(w, h)) return { mark: null, confidence: 0 };
  const grid = gridFor(w, h);
  const count = grid.across * grid.down;
  const g = await grey(img, grid);
  const votes = new Float64Array(BITS);
  const each = new Float64Array(count);
  for (let i = 0; i < count; i++) {
    each[i] = project(dct(block(g, grid, i)), grid.flip[i]);
    // Each block has one vote, and a sliver more for a clear one, which only breaks ties.
    votes[grid.order[i]] += Math.sign(each[i]) + Math.max(-1, Math.min(1, each[i] / TARGET)) * 0.01;
  }
  const bits = Array.from(votes, (v) => (v > 0 ? 1 : 0));
  let agree = 0;
  for (let i = 0; i < count; i++) if ((each[i] > 0 ? 1 : 0) === bits[grid.order[i]]) agree++;

  return { mark: fromBits(bits), confidence: agree / count };
}
