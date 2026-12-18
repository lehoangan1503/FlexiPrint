/**
 * Paste-back v2 (chúa thượng 18/12/2026 "Có, đưa lên"; offline test + numbers: docs/memory/2026-12-18_soc-ngang-anh-relight.md):
 * the Blender print face over the GPT-relit picture, so the design pixels still come from Blender, with
 *  (a) align — the face is moved (smooth field, at most 12 px) to where GPT actually drew the blanket, so no double edge;
 *  (b) light — the GPT picture's broad light carried across (ratio of the two blurred pictures, σ = long side/120, 0.5–1.2);
 *  (c) fabric — GPT's fine luminance texture laid on the face, minus whatever repeats the design's own lines, and kept
 *      off strong design edges (text stays clean);
 *  (d) hem — face mask pulled in 3 px and feathered 2 px, so GPT's sewn edge stays.
 * Pure JS on Float32Array (no opencv on the server); sharp only decodes/encodes. ~2–4 s on a 960×1200 picture.
 */
import sharp from "sharp";

type F = Float32Array;

/** Gaussian blur approximated by 3 box passes (horizontal + vertical), in place-safe: returns a new array. */
function blur(src: F, W: number, H: number, sigma: number): F {
  if (sigma <= 0) return src.slice();
  const n = 3;
  const wIdeal = Math.sqrt((12 * sigma * sigma) / n + 1);
  let wl = Math.floor(wIdeal);
  if (wl % 2 === 0) wl--;
  const m = Math.round((12 * sigma * sigma - n * wl * wl - 4 * n * wl - 3 * n) / (-4 * wl - 4));
  const radii = [0, 1, 2].map((i) => ((i < m ? wl : wl + 2) - 1) / 2);
  let a = src.slice();
  let b = new Float32Array(src.length);
  for (const r of radii) {
    if (r < 1) continue;
    boxH(a, b, W, H, r);
    boxV(b, a, W, H, r);
  }
  return a;
}
function boxH(s: F, d: F, W: number, H: number, r: number) {
  const k = 1 / (2 * r + 1);
  for (let y = 0; y < H; y++) {
    const o = y * W;
    let acc = 0;
    for (let i = -r; i <= r; i++) acc += s[o + Math.min(W - 1, Math.max(0, i))];
    for (let x = 0; x < W; x++) {
      d[o + x] = acc * k;
      acc += s[o + Math.min(W - 1, x + r + 1)] - s[o + Math.max(0, x - r)];
    }
  }
}
function boxV(s: F, d: F, W: number, H: number, r: number) {
  const k = 1 / (2 * r + 1);
  for (let x = 0; x < W; x++) {
    let acc = 0;
    for (let i = -r; i <= r; i++) acc += s[Math.min(H - 1, Math.max(0, i)) * W + x];
    for (let y = 0; y < H; y++) {
      d[y * W + x] = acc * k;
      acc += s[Math.min(H - 1, y + r + 1) * W + x] - s[Math.max(0, y - r) * W + x];
    }
  }
}

function sample(a: F, W: number, H: number, x: number, y: number): number {
  x = Math.min(W - 1, Math.max(0, x));
  y = Math.min(H - 1, Math.max(0, y));
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const x1 = Math.min(W - 1, x0 + 1), y1 = Math.min(H - 1, y0 + 1);
  const fx = x - x0, fy = y - y0;
  const t = a[y0 * W + x0] * (1 - fx) + a[y0 * W + x1] * fx;
  const u = a[y1 * W + x0] * (1 - fx) + a[y1 * W + x1] * fx;
  return t * (1 - fy) + u * fy;
}

/**
 * Smooth displacement GPT → Blender: for each GPT pixel, where the same spot sits in the Blender picture.
 * Block matching (zero-mean normalised correlation) on half-size gray, grid 16 px, block 32 px, search ±12 px,
 * only near the print face; then confidence-weighted smoothing (σ ≈ 24 px) and clamp ±12 px.
 */
function alignField(g: F, b: F, face: Uint8Array, W: number, H: number): { fx: F; fy: F } {
  const w = Math.floor(W / 2), h = Math.floor(H / 2);
  const half = (a: F) => {
    const o = new Float32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = 2 * y * W + 2 * x;
      o[y * w + x] = (a[i] + a[i + 1] + a[i + W] + a[i + W + 1]) / 4;
    }
    return o;
  };
  const gs = blur(half(g), w, h, 0.7), bs = blur(half(b), w, h, 0.7);
  const step = 8, B = 8, S = 6; // half-size: grid 8, block ±8 (17 px), search ±6
  const gw = Math.ceil(w / step), gh = Math.ceil(h / step);
  const dx = new Float32Array(gw * gh), dy = new Float32Array(gw * gh), cf = new Float32Array(gw * gh);
  for (let cy = 0; cy < gh; cy++) for (let cx = 0; cx < gw; cx++) {
    const x = Math.min(w - 1 - B - S, Math.max(B + S, cx * step)), y = Math.min(h - 1 - B - S, Math.max(B + S, cy * step));
    // only cells touching the face (full-res face map, checked on a few points)
    let near = false;
    for (let yy = -2; yy <= 2 && !near; yy++) for (let xx = -2; xx <= 2 && !near; xx++) {
      const X = Math.min(W - 1, Math.max(0, 2 * (x + xx * 6))), Y = Math.min(H - 1, Math.max(0, 2 * (y + yy * 6)));
      if (face[Y * W + X]) near = true;
    }
    if (!near) continue;
    let mg = 0;
    for (let v = -B; v <= B; v++) for (let u = -B; u <= B; u++) mg += gs[(y + v) * w + x + u];
    const N = (2 * B + 1) ** 2;
    mg /= N;
    let vg = 0;
    for (let v = -B; v <= B; v++) for (let u = -B; u <= B; u++) { const d = gs[(y + v) * w + x + u] - mg; vg += d * d; }
    if (vg / N < 25) continue; // flat block: no evidence
    const sc = new Float32Array((2 * S + 1) ** 2);
    let best = -2, bi = 0, bj = 0;
    for (let j = -S; j <= S; j++) for (let i = -S; i <= S; i++) {
      let mb = 0;
      for (let v = -B; v <= B; v++) for (let u = -B; u <= B; u++) mb += bs[(y + j + v) * w + x + i + u];
      mb /= N;
      let c = 0, vb = 0;
      for (let v = -B; v <= B; v++) {
        const og = (y + v) * w + x, ob = (y + j + v) * w + x + i;
        for (let u = -B; u <= B; u++) { const d = bs[ob + u] - mb; c += (gs[og + u] - mg) * d; vb += d * d; }
      }
      const z = c / Math.sqrt(vg * vb + 1e-6);
      sc[(j + S) * (2 * S + 1) + i + S] = z;
      if (z > best) { best = z; bi = i; bj = j; }
    }
    if (best < 0.5) continue;
    // sub-pixel: parabola through the neighbours
    const at = (i: number, j: number) => sc[(j + S) * (2 * S + 1) + i + S];
    let si = bi, sj = bj;
    if (Math.abs(bi) < S) { const l = at(bi - 1, bj), r = at(bi + 1, bj), d = l - 2 * best + r; if (d < 0) si += (l - r) / (2 * d); }
    if (Math.abs(bj) < S) { const l = at(bi, bj - 1), r = at(bi, bj + 1), d = l - 2 * best + r; if (d < 0) sj += (l - r) / (2 * d); }
    const k = cy * gw + cx;
    dx[k] = si * 2; dy[k] = sj * 2; cf[k] = (best - 0.5) * 2;
  }
  // confidence-weighted smoothing on the grid (σ 1.5 cells ≈ 24 px), cells with no evidence pull toward 0
  const wx = new Float32Array(gw * gh), wy = new Float32Array(gw * gh);
  for (let k = 0; k < cf.length; k++) { wx[k] = dx[k] * cf[k]; wy[k] = dy[k] * cf[k]; }
  const sx = blur(wx, gw, gh, 1.5), sy = blur(wy, gw, gh, 1.5), sw = blur(cf, gw, gh, 1.5);
  const clamp = (v: number) => Math.max(-12, Math.min(12, v));
  for (let k = 0; k < cf.length; k++) { const d = sw[k] + 0.05; sx[k] = clamp(sx[k] / d); sy[k] = clamp(sy[k] / d); }
  const fx = new Float32Array(W * H), fy = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const gx = x / 2 / step, gy = y / 2 / step;
    fx[y * W + x] = sample(sx, gw, gh, gx, gy);
    fy[y * W + x] = sample(sy, gw, gh, gx, gy);
  }
  return { fx, fy };
}

export async function pasteFaceV2(blender: Buffer, gptPicture: Buffer, uvPng: Buffer): Promise<Buffer> {
  const meta = await sharp(blender).metadata();
  const W = meta.width ?? 960;
  const H = meta.height ?? 1200;
  const N = W * H;
  const rgb = (buf: Buffer) => sharp(buf).resize(W, H, { fit: "fill", kernel: "lanczos3" }).removeAlpha().toColourspace("srgb").raw().toBuffer();
  const [g8, b8] = await Promise.all([rgb(gptPicture), rgb(blender)]);
  // the uv map's blue channel = 1 on the print face; one channel taken explicitly (2026-12-18 stripes: sharp hands
  // 1-channel raws back as 3 channels after some ops)
  const uv = await sharp(uvPng).resize(W, H, { fit: "fill", kernel: "nearest" }).extractChannel(2).raw({ depth: "uchar" }).toBuffer();
  if (g8.length !== N * 3 || b8.length !== N * 3 || uv.length !== N) throw new Error(`paste: sizes ${g8.length}/${b8.length}/${uv.length} for ${W}×${H}`);
  const face = new Uint8Array(N);
  for (let p = 0; p < N; p++) face[p] = uv[p] > 127 ? 1 : 0;

  const ch = (buf: Buffer, c: number) => { const o = new Float32Array(N); for (let p = 0; p < N; p++) o[p] = buf[p * 3 + c]; return o; };
  const G = [0, 1, 2].map((c) => ch(g8, c));
  const Bc = [0, 1, 2].map((c) => ch(b8, c));
  const gray = (a: F[]) => { const o = new Float32Array(N); for (let p = 0; p < N; p++) o[p] = 0.299 * a[0][p] + 0.587 * a[1][p] + 0.114 * a[2][p]; return o; };

  // (a) align
  const { fx, fy } = alignField(gray(G), gray(Bc), face, W, H);
  const faceF = new Float32Array(N);
  for (let p = 0; p < N; p++) faceF[p] = face[p];
  const warp = (a: F) => { const o = new Float32Array(N); for (let y = 0, p = 0; y < H; y++) for (let x = 0; x < W; x++, p++) o[p] = sample(a, W, H, x + fx[p], y + fy[p]); return o; };
  const Bw = Bc.map(warp);
  const faceW = warp(faceF);

  // (b) light
  const sg = Math.max(W, H) / 120;
  const lit = [0, 1, 2].map((c) => {
    const gg = blur(G[c], W, H, sg), bb = blur(Bw[c], W, H, sg), o = new Float32Array(N);
    for (let p = 0; p < N; p++) o[p] = Bw[c][p] * Math.min(1.2, Math.max(0.5, (gg[p] + 1) / (bb[p] + 1)));
    return o;
  });

  // (c) fabric texture
  const Lg = gray(G), Lb = gray(lit);
  const lgB = blur(Lg, W, H, 2), lbB = blur(Lb, W, H, 2);
  const hg = new Float32Array(N), hb = new Float32Array(N), gb = new Float32Array(N), bbq = new Float32Array(N), ab = new Float32Array(N);
  for (let p = 0; p < N; p++) { hg[p] = Lg[p] - lgB[p]; hb[p] = Lb[p] - lbB[p]; gb[p] = hg[p] * hb[p]; bbq[p] = hb[p] * hb[p]; ab[p] = Math.abs(hb[p]); }
  const cov = blur(gb, W, H, 6), vr = blur(bbq, W, H, 6), edge = blur(ab, W, H, 1.5);
  const gain = new Float32Array(N);
  for (let p = 0; p < N; p++) {
    const a = Math.min(1.5, Math.max(0, cov[p] / (vr[p] + 4)));
    const tex = (hg[p] - a * hb[p]) * Math.exp(-edge[p] / 6);
    gain[p] = 1 + (0.9 * tex) / (lbB[p] + 8);
  }

  // (d) mask: pull in 3 px (7×7 min), feather σ 2
  const bin = new Float32Array(N);
  for (let p = 0; p < N; p++) bin[p] = faceW[p] > 0.5 ? 1 : 0;
  const er = new Float32Array(N), er2 = new Float32Array(N);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let m = 1;
    for (let i = -3; i <= 3 && m; i++) m = Math.min(m, bin[y * W + Math.min(W - 1, Math.max(0, x + i))]);
    er[y * W + x] = m;
  }
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let m = 1;
    for (let i = -3; i <= 3 && m; i++) m = Math.min(m, er[Math.min(H - 1, Math.max(0, y + i)) * W + x]);
    er2[y * W + x] = m;
  }
  const mask = blur(er2, W, H, 2);

  const out = Buffer.alloc(N * 3);
  for (let p = 0; p < N; p++) {
    const m = mask[p];
    for (let c = 0; c < 3; c++) {
      const v = G[c][p] * (1 - m) + lit[c][p] * gain[p] * m;
      out[p * 3 + c] = v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
    }
  }
  return sharp(out, { raw: { width: W, height: H, channels: 3 } }).jpeg({ quality: 92 }).toBuffer();
}
