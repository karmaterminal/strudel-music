/**
 * The effects both renderers share until #67 picks one (#68): superdough 1.1.0's filters,
 * distortion, delay and reverb (superdough.mjs, helpers.mjs createFilter, worklets.mjs,
 * feedbackdelay.mjs, reverb.mjs and reverbGen.mjs). offline-render-v2 builds Web Audio nodes
 * from these settings; chunked-render runs the same arithmetic on its own buffers.
 *
 * What superdough does with an event, after its envelope and gain: a lowpass if it has `cutoff`,
 * a highpass if it has `hcutoff`, `distort`, then the pan. From there it goes to the output and,
 * by sends, to the delay and the reverb of its `orbit`. Each orbit has one delay and one reverb.
 */

import { mulberry32 } from './sounds.mjs';

// ── Filters ──

// A biquad's coefficients as the Web Audio spec computes them for BiquadFilterNode, which
// superdough's default '12db' filters are: Q in dB for lowpass and highpass, a plain ratio for
// bandpass. At 0 Hz and at the Nyquist frequency a filter passes everything or nothing, as
// browsers make it, instead of putting its poles on the unit circle.
export function biquadCoefficients(type, frequency, Q, sampleRate) {
  const f = Math.min(Math.max(Number(frequency) || 0, 0), sampleRate / 2) / (sampleRate / 2);
  const pass = { b0: 1, b1: 0, b2: 0, a1: 0, a2: 0 };
  const none = { b0: 0, b1: 0, b2: 0, a1: 0, a2: 0 };
  if (type === 'lowpass' && (f >= 1 || f <= 0)) return f >= 1 ? pass : none;
  if (type === 'highpass' && (f >= 1 || f <= 0)) return f >= 1 ? none : pass;
  if (type === 'bandpass' && (f >= 1 || f <= 0 || !(Q > 0))) return f > 0 && f < 1 ? pass : none;
  const w = Math.PI * f;
  const cos = Math.cos(w);
  const alpha = type === 'bandpass' ? Math.sin(w) / (2 * Q) : Math.sin(w) / (2 * Math.pow(10, Q / 20));
  const a0 = 1 + alpha;
  let b0, b1, b2;
  if (type === 'lowpass') [b0, b1, b2] = [(1 - cos) / 2, 1 - cos, (1 - cos) / 2];
  else if (type === 'highpass') [b0, b1, b2] = [(1 + cos) / 2, -(1 + cos), (1 + cos) / 2];
  else if (type === 'bandpass') [b0, b1, b2] = [alpha, 0, -alpha];
  else throw new Error(`no biquad type ${type}`);
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: -2 * cos / a0, a2: (1 - alpha) / a0 };
}

// A biquad that filters one channel a sample at a time, keeping its state between calls.
export function makeBiquad(type, frequency, Q, sampleRate) {
  const { b0, b1, b2, a1, a2 } = biquadCoefficients(type, frequency, Q, sampleRate);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  return (x) => {
    const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = x; y2 = y1; y1 = y;
    return y;
  };
}

// The filters superdough gives an event, in its order: [type, frequency, Q]. Its default
// resonance is 1 (dB). Filter envelopes (lpenv, hpattack and the rest) aren't played.
export function eventFilters(v) {
  const filters = [];
  if (v.cutoff !== undefined) filters.push(['lowpass', v.cutoff, v.resonance ?? 1]);
  if (v.hcutoff !== undefined) filters.push(['highpass', v.hcutoff, v.hresonance ?? 1]);
  return filters;
}

// ── Distortion ──

// superdough's distort-processor: a soft clipper that drives harder as `distort` grows, scaled
// by `distortvol` (clamped to 0.001..1). Null for an event without a usable `distort`.
export function eventDistortion(v) {
  const distort = Number(v.distort);
  if (v.distort === undefined || !Number.isFinite(distort)) return null;
  const shape = Math.expm1(distort);
  const post = Math.max(0.001, Math.min(1, Number(v.distortvol ?? 1) || 0));
  return (x) => ((1 + shape) * x) / (1 + shape * Math.abs(x)) * post;
}

// The same curve for a WaveShaperNode, over inputs from -range to range: a node in front of the
// shaper scales the signal by 1 / range, since a shaper holds its last value past ±1.
// An odd number of points puts one at exactly 0, so silence stays silent.
export function distortionCurve(shaper, range = 4, points = 8193) {
  return Float32Array.from({ length: points }, (_, i) => shaper(range * (2 * i / (points - 1) - 1)));
}

// ── Delay ──

// What an event sends to its orbit's delay, or null: superdough sends only when delay,
// delaytime and delayfeedback are all above 0, with delaytime 0.25 and delayfeedback 0.5 if
// the event leaves them out. The delay holds at most a second (DelayNode's default
// maxDelayTime), and feedback is clamped to 0.98.
export function eventDelay(v) {
  const amount = Number(v.delay ?? 0);
  const time = Number(v.delaytime ?? 0.25);
  const feedback = Number(v.delayfeedback ?? 0.5);
  if (!(amount > 0 && time > 0 && feedback > 0)) return null;
  return { amount, time: Math.min(time, 1), feedback: Math.min(feedback, 0.98) };
}

// superdough's FeedbackDelayNode for one orbit: a stereo delay line fed back into itself; what
// comes out is the echoes alone. Each event that sends to it sets its time and feedback from
// the moment it starts (`set`). In Web Audio a delay inside a feedback loop is at least one
// render quantum, 128 frames, long.
export function makeFeedbackDelay(sampleRate) {
  const size = Math.ceil(sampleRate) + 256; // a second, and room to read behind it
  const left = new Float32Array(size), right = new Float32Array(size);
  let pos = 0, delay = 0.25 * sampleRate, feedback = 0.5;
  return {
    set({ time, feedback: fb }) {
      delay = Math.max(time * sampleRate, 128);
      feedback = fb;
    },
    // Takes one input frame and returns the echo for it in `out` ([left, right]).
    step(inL, inR, out) {
      const at = pos - delay;
      const i = Math.floor(at);
      const frac = at - i;
      const i0 = ((i % size) + size) % size;
      const i1 = (i0 + 1) % size;
      const l = left[i0] + frac * (left[i1] - left[i0]);
      const r = right[i0] + frac * (right[i1] - right[i0]);
      left[pos] = inL + feedback * l;
      right[pos] = inR + feedback * r;
      pos = (pos + 1) % size;
      out[0] = l;
      out[1] = r;
    },
  };
}

// ── Reverb ──

const ROOM_DEFAULTS = { size: 2, fade: 0.1, lp: 15000, dim: 1000 };

// The room an orbit's reverb has after an event with room > 0, given the one it had (or null).
// superdough builds a reverb the first time an orbit needs one and rebuilds its impulse response
// when an event's roomsize, roomfade, roomlp or roomdim differs from what it was built with. A
// setting the event leaves out doesn't count as a change, and a rebuild fills in the defaults
// for the settings it leaves out.
//
// Strudel swaps the impulse response under every sound still ringing on the orbit. The
// renderers keep one reverb per room instead, so a tail rings out in the room it started in.
export function nextRoom(current, v) {
  const wanted = { size: v.roomsize, fade: v.roomfade, lp: v.roomlp, dim: v.roomdim };
  const changed = !current || Object.keys(wanted).some((k) => wanted[k] !== undefined && wanted[k] !== current[k]);
  if (!changed) return current;
  return Object.fromEntries(Object.entries(ROOM_DEFAULTS).map(([k, d]) => [k, wanted[k] ?? d]));
}

// A name for a room. Its impulse response depends on nothing else, so orbits in the same room
// can share one reverb.
export const roomKey = ({ size, fade, lp, dim }) => `${size}|${fade}|${lp}|${dim}`;

// superdough's impulse response (reverbGen.mjs): for each of two channels, noise that fades to
// -60 dB over `size` seconds and lasts 1.5 times that, faded in over `fade` seconds, under a
// lowpass that glides from `lp` to `dim` Hz over `size` seconds (skipped when lp is 0).
// superdough draws the noise from Math.random; here it comes from a seed made from the room,
// so a render comes out the same every time and in both renderers.
export function reverbImpulse({ size, fade, lp, dim }, sampleRate) {
  const decayTime = Number(size) > 0 ? Number(size) : 0;
  const frames = Math.max(1, Math.round(decayTime * 1.5 * sampleRate));
  const decayFrames = Math.max(1, Math.round(decayTime * sampleRate));
  const fadeFrames = Math.min(frames, Math.round((Number(fade) || 0) * sampleRate));
  const decayBase = Math.pow(1 / 1000, 1 / decayFrames);
  const channels = [0, 1].map((ch) => {
    const random = mulberry32(seedFor(`${ch}|${decayTime}|${fade}|${lp}|${dim}`));
    const data = new Float32Array(decayTime > 0 ? frames : 1);
    if (decayTime > 0) {
      let level = 1;
      for (let j = 0; j < frames; j++, level *= decayBase) data[j] = (random() * 2 - 1) * level;
      for (let j = 0; j < fadeFrames; j++) data[j] *= j / fadeFrames;
    }
    return data;
  });
  if (Number(lp)) gradualLowpass(channels, Number(lp), Number(dim) || 0, decayTime, sampleRate);
  return channels;
}

// reverbGen's applyGradualLowpass: a lowpass with Q 0.0001 dB whose cutoff moves in a straight
// line from `start` to `end` Hz over `seconds`, then stays at `end`. Both are capped at the
// Nyquist frequency. The coefficients follow the cutoff sample by sample.
function gradualLowpass(channels, start, end, seconds, sampleRate) {
  const nyquist = sampleRate / 2;
  const from = Math.min(start, nyquist), to = Math.min(end, nyquist);
  const rampFrames = seconds * sampleRate;
  const states = channels.map(() => [0, 0, 0, 0]);
  for (let j = 0; j < channels[0].length; j++) {
    const frequency = j < rampFrames ? from + (to - from) * (j / rampFrames) : to;
    const { b0, b1, b2, a1, a2 } = biquadCoefficients('lowpass', frequency, 0.0001, sampleRate);
    channels.forEach((data, ch) => {
      const s = states[ch];
      const x = data[j];
      const y = b0 * x + b1 * s[0] + b2 * s[1] - a1 * s[2] - a2 * s[3];
      s[1] = s[0]; s[0] = x; s[3] = s[2]; s[2] = y;
      data[j] = y;
    });
  }
}

// A 32-bit seed from a string (FNV-1a).
function seedFor(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

// The gain a ConvolverNode applies to an impulse response when `normalize` is true, as it is in
// superdough: the Web Audio spec's "calculateNormalizationScale".
export function convolverScale(channels, sampleRate) {
  let sum = 0;
  for (const data of channels) for (let i = 0; i < data.length; i++) sum += data[i] * data[i];
  let power = Math.sqrt(sum / (channels.length * channels[0].length));
  if (!Number.isFinite(power) || power < 0.000125) power = 0.000125;
  let scale = (1 / power) * 0.00125 * (44100 / sampleRate);
  if (channels.length === 4) scale *= 0.5;
  return scale;
}

// ── Convolution for chunked-render ──

// An in-place radix-2 FFT of `n` complex points (n a power of 2) held in two Float64Arrays.
// `inverse` runs it backwards without the 1/n scale.
function makeFft(n) {
  const levels = Math.log2(n);
  if (!Number.isInteger(levels)) throw new Error(`FFT size ${n} is not a power of 2`);
  const reverse = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    let r = 0;
    for (let b = 0, x = i; b < levels; b++, x >>= 1) r = (r << 1) | (x & 1);
    reverse[i] = r;
  }
  // The twiddles of the stage that joins pairs of `half` points, at [half, 2 half): e^(-πij/half)
  const cos = new Float64Array(n), sin = new Float64Array(n);
  for (let half = 1; half < n; half <<= 1) {
    for (let j = 0; j < half; j++) {
      cos[half + j] = Math.cos(Math.PI * j / half);
      sin[half + j] = -Math.sin(Math.PI * j / half);
    }
  }
  return (re, im, inverse = false) => {
    for (let i = 0; i < n; i++) {
      const j = reverse[i];
      if (j > i) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    const sign = inverse ? -1 : 1;
    for (let half = 1; half < n; half <<= 1) {
      for (let start = 0; start < n; start += 2 * half) {
        for (let j = 0; j < half; j++) {
          const wr = cos[half + j], wi = sign * sin[half + j];
          const a = start + j, b = a + half;
          const br = re[b], bi = im[b];
          const tr = br * wr - bi * wi, ti = br * wi + bi * wr;
          re[b] = re[a] - tr; im[b] = im[a] - ti;
          re[a] += tr; im[a] += ti;
        }
      }
    }
  };
}

// A block size that keeps the work per frame low for an impulse response this long: a sixteenth
// of it, as a power of 2 from 4,096 to 65,536 frames.
function blockFor(length) {
  return Math.min(65536, Math.max(4096, 2 ** Math.ceil(Math.log2(Math.max(1, length / 16)))));
}

/**
 * Convolves a stereo stream with a stereo impulse response (left with left, right with right, as
 * a ConvolverNode does with two channels) and multiplies by `scale`. It works a block of `block`
 * frames at a time (uniformly partitioned overlap-save): `write` takes any number of frames and
 * calls `emit(offset, left, right)` with the output of each block it completes, `offset` counted
 * in frames from the stream's start; `flush` finishes the last, partial block. Output frame i
 * comes from input frames up to i, so it lines up with the input: there is no latency to undo.
 * A block of silence isn't emitted.
 *
 * Both channels go through one complex FFT (left as the real part, right as the imaginary), and
 * blocks that no sound reaches any more cost next to nothing.
 */
export function makeStreamConvolver([irL, irR], scale = 1, block = blockFor(irL.length)) {
  const B = block, N = 2 * B, bins = B + 1;
  const parts = Math.max(1, Math.ceil(irL.length / B));
  const fft = makeFft(N);
  const re = new Float64Array(N), im = new Float64Array(N);

  // Splits the FFT of (left + i·right) into the half spectra of left and right.
  const split = (outL, outR, at) => {
    for (let k = 0; k < bins; k++) {
      const m = (N - k) % N;
      const zr = re[k], zi = im[k], cr = re[m], ci = -im[m];
      outL[at + 2 * k] = (zr + cr) / 2;
      outL[at + 2 * k + 1] = (zi + ci) / 2;
      outR[at + 2 * k] = (zi - ci) / 2;
      outR[at + 2 * k + 1] = -(zr - cr) / 2;
    }
  };

  // The impulse response's partitions, as half spectra: B frames each, padded to N.
  const hL = new Float32Array(parts * bins * 2), hR = new Float32Array(parts * bins * 2);
  for (let p = 0; p < parts; p++) {
    re.fill(0); im.fill(0);
    for (let j = 0; j < B; j++) {
      re[j] = (irL[p * B + j] ?? 0) * scale;
      im[j] = (irR[p * B + j] ?? 0) * scale;
    }
    fft(re, im);
    split(hL, hR, p * bins * 2);
  }

  // The last `parts` input blocks' spectra, newest at `slot`; `silent[s]` marks a block of zeros.
  const xL = new Float32Array(parts * bins * 2), xR = new Float32Array(parts * bins * 2);
  const silent = new Uint8Array(parts).fill(1);
  let slot = 0;
  const previous = [new Float32Array(B), new Float32Array(B)];
  const current = [new Float32Array(B), new Float32Array(B)];
  const yL = new Float64Array(bins * 2), yR = new Float64Array(bins * 2);
  let fill = 0, blocks = 0;

  function runBlock(emit) {
    const [inL, inR] = current;
    let quiet = true;
    for (let j = 0; j < B && quiet; j++) if (inL[j] !== 0 || inR[j] !== 0) quiet = false;
    const [prevL, prevR] = previous;
    let prevQuiet = true;
    for (let j = 0; j < B && prevQuiet; j++) if (prevL[j] !== 0 || prevR[j] !== 0) prevQuiet = false;
    slot = (slot + parts - 1) % parts;
    if (quiet && prevQuiet) {
      silent[slot] = 1;
    } else {
      for (let j = 0; j < B; j++) {
        re[j] = prevL[j]; im[j] = prevR[j];
        re[B + j] = inL[j]; im[B + j] = inR[j];
      }
      fft(re, im);
      split(xL, xR, slot * bins * 2);
      silent[slot] = 0;
    }
    if (!silent.every(Boolean)) {
      const outL = new Float32Array(B), outR = new Float32Array(B);
      yL.fill(0); yR.fill(0);
      for (let p = 0; p < parts; p++) {
        const s = (slot + p) % parts;
        if (silent[s]) continue;
        const xo = s * bins * 2, ho = p * bins * 2;
        for (let k = 0; k < 2 * bins; k += 2) {
          const ar = xL[xo + k], ai = xL[xo + k + 1], br = hL[ho + k], bi = hL[ho + k + 1];
          yL[k] += ar * br - ai * bi;
          yL[k + 1] += ar * bi + ai * br;
          const cr = xR[xo + k], ci = xR[xo + k + 1], dr = hR[ho + k], di = hR[ho + k + 1];
          yR[k] += cr * dr - ci * di;
          yR[k + 1] += cr * di + ci * dr;
        }
      }
      // Back to one spectrum, Y = YL + i·YR, filling the upper half from the lower.
      for (let k = 0; k < bins; k++) {
        const lr = yL[2 * k], li = yL[2 * k + 1], rr = yR[2 * k], ri = yR[2 * k + 1];
        re[k] = lr - ri; im[k] = li + rr;
        if (k > 0 && k < B) { re[N - k] = lr + ri; im[N - k] = rr - li; }
      }
      fft(re, im, true);
      for (let j = 0; j < B; j++) {
        outL[j] = re[B + j] / N;
        outR[j] = im[B + j] / N;
      }
      emit(blocks * B, outL, outR);
    }
    blocks++;
    previous[0].set(inL); previous[1].set(inR);
    current[0].fill(0); current[1].fill(0);
    fill = 0;
  }

  return {
    write(left, right, emit) {
      for (let i = 0; i < left.length; ) {
        const n = Math.min(B - fill, left.length - i);
        current[0].set(left.subarray(i, i + n), fill);
        current[1].set(right.subarray(i, i + n), fill);
        fill += n;
        i += n;
        if (fill === B) runBlock(emit);
      }
    },
    flush(emit) {
      if (fill > 0) runBlock(emit);
    },
  };
}
