// The effects both renderers share (src/runtime/effects.mjs, #68), checked against Web Audio's
// own nodes in node-web-audio-api, which offline-render-v2 plays them through, and against
// superdough 1.1.0's rules.
// Run with: npm run test:unit
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import {
  biquadCoefficients, makeBiquad, eventFilters, eventDistortion, distortionCurve, eventDelay,
  makeFeedbackDelay, nextRoom, roomKey, reverbImpulse, convolverScale, makeStreamConvolver,
} from '../src/runtime/effects.mjs';
import { mulberry32 } from '../src/runtime/sounds.mjs';

const require = createRequire(import.meta.url);
const nwa = require('node-web-audio-api');
const sampleRate = 44100;

// Renders `build(ctx, source)` for `frames` frames, the source playing `input` (one array per
// channel) from time 0, and returns the output's channels.
async function renderNative(input, frames, build, channels = 1) {
  const ctx = new nwa.OfflineAudioContext(channels, frames, sampleRate);
  const buffer = ctx.createBuffer(input.length, input[0].length, sampleRate);
  input.forEach((data, ch) => buffer.copyToChannel(data, ch));
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  build(ctx, source).connect(ctx.destination);
  source.start(0);
  const out = await ctx.startRendering();
  return Array.from({ length: channels }, (_, ch) => out.getChannelData(ch));
}

const impulse = (length = 1) => Object.assign(new Float32Array(length), { 0: 1 });
const maxError = (a, b, n = a.length) => {
  let max = 0;
  for (let i = 0; i < n; i++) max = Math.max(max, Math.abs(a[i] - b[i]));
  return max;
};

test('a biquad filters as a BiquadFilterNode does, Q in dB for lowpass and highpass', async () => {
  for (const [type, frequency, Q] of [['lowpass', 800, 1], ['lowpass', 6000, 1.5], ['highpass', 1200, 1], ['highpass', 200, 5]]) {
    const [native] = await renderNative([impulse()], 2048, (ctx, source) => {
      const filter = ctx.createBiquadFilter();
      filter.type = type;
      filter.frequency.value = frequency;
      filter.Q.value = Q;
      source.connect(filter);
      return filter;
    });
    const filter = makeBiquad(type, frequency, Q, sampleRate);
    const ours = Float32Array.from({ length: 2048 }, (_, i) => filter(i === 0 ? 1 : 0));
    const error = maxError(ours, native);
    assert.ok(error < 1e-6, `${type} ${frequency} Hz Q ${Q}: off by ${error}`);
  }
});

test('a filter at 0 Hz or past Nyquist passes everything or nothing', () => {
  const pass = { b0: 1, b1: 0, b2: 0, a1: 0, a2: 0 };
  const none = { b0: 0, b1: 0, b2: 0, a1: 0, a2: 0 };
  assert.deepEqual(biquadCoefficients('lowpass', 30000, 1, sampleRate), pass);
  assert.deepEqual(biquadCoefficients('lowpass', 0, 1, sampleRate), none);
  assert.deepEqual(biquadCoefficients('highpass', 30000, 1, sampleRate), none);
  assert.deepEqual(biquadCoefficients('highpass', -5, 1, sampleRate), pass);
});

test('an event gets a lowpass for cutoff and a highpass for hcutoff, resonance 1 unless set', () => {
  assert.deepEqual(eventFilters({ s: 'bd' }), []);
  assert.deepEqual(eventFilters({ cutoff: 500 }), [['lowpass', 500, 1]]);
  assert.deepEqual(eventFilters({ hcutoff: 300, hresonance: 4 }), [['highpass', 300, 4]]);
  assert.deepEqual(eventFilters({ hcutoff: 300, cutoff: 900, resonance: 2 }),
    [['lowpass', 900, 2], ['highpass', 300, 1]]);
});

test("distort is superdough's soft clipper, scaled by distortvol", () => {
  assert.equal(eventDistortion({ s: 'bd' }), null);
  assert.equal(eventDistortion({ distort: 'loud' }), null);
  const shaper = eventDistortion({ distort: 2, distortvol: 0.5 });
  const k = Math.expm1(2);
  for (const x of [-1, -0.3, 0, 0.01, 0.5, 1]) {
    assert.ok(Math.abs(shaper(x) - ((1 + k) * x) / (1 + k * Math.abs(x)) * 0.5) < 1e-12);
  }
  // distortvol is clamped to 0.001..1
  assert.equal(eventDistortion({ distort: 1, distortvol: 5 })(1), 1);
  assert.ok(Math.abs(eventDistortion({ distort: 1, distortvol: 0 })(1) - 0.001) < 1e-12);
});

test('the distortion curve, behind a 1/4 gain, makes a WaveShaperNode play the soft clipper', async () => {
  for (const distort of [0.5, 1.5, 3]) {
    const shaper = eventDistortion({ distort, distortvol: 0.5 });
    const curve = distortionCurve(shaper, 4);
    assert.equal(curve[(curve.length - 1) / 2], 0, 'silence stays silent');
    const input = Float32Array.from({ length: 4410 }, (_, i) => 0.9 * Math.sin(2 * Math.PI * 441 * i / sampleRate));
    const [native] = await renderNative([input], input.length, (ctx, source) => {
      const scale = ctx.createGain();
      scale.gain.value = 1 / 4;
      const ws = ctx.createWaveShaper();
      ws.curve = curve;
      source.connect(scale);
      scale.connect(ws);
      return ws;
    });
    const error = maxError(native, input.map(shaper));
    assert.ok(error < 1e-4, `distort ${distort}: off by ${error}`);
  }
});

test('an event sends to the delay only with delay, delaytime and delayfeedback above 0', () => {
  assert.equal(eventDelay({ s: 'bd' }), null);
  assert.equal(eventDelay({ delay: 0.5, delaytime: 0 }), null);
  assert.equal(eventDelay({ delay: 0.5, delayfeedback: 0 }), null);
  assert.deepEqual(eventDelay({ delay: 0.5 }), { amount: 0.5, time: 0.25, feedback: 0.5 });
  // a second at most (DelayNode's default maxDelayTime), feedback clamped to 0.98
  assert.deepEqual(eventDelay({ delay: 1, delaytime: 3, delayfeedback: 2 }), { amount: 1, time: 1, feedback: 0.98 });
});

test('the feedback delay echoes as a DelayNode fed back through a gain, 128 frames at least', async () => {
  for (const [time, feedback] of [[0.1, 0.5], [0.0123456, 0.7], [0.001, 0.5]]) {
    const frames = 20000;
    const [native] = await renderNative([impulse()], frames, (ctx, source) => {
      const delay = ctx.createDelay(1);
      delay.delayTime.value = time;
      const gain = ctx.createGain();
      gain.gain.value = feedback;
      delay.connect(gain);
      gain.connect(delay);
      source.connect(delay);
      return delay;
    });
    const line = makeFeedbackDelay(sampleRate);
    line.set({ time, feedback });
    const echo = [0, 0];
    const ours = Float32Array.from({ length: frames }, (_, i) => (line.step(i === 0 ? 1 : 0, 0, echo), echo[0]));
    const error = maxError(ours, native);
    assert.ok(error < 1e-4, `delay ${time} s, feedback ${feedback}: off by ${error}`);
  }
});

test('a new delay time or feedback takes effect from the frame it is set at', () => {
  const line = makeFeedbackDelay(sampleRate);
  line.set({ time: 0.01, feedback: 0.5 });
  const echo = [0, 0];
  const heard = [];
  for (let i = 0; i < 4000; i++) {
    if (i === 1000) line.set({ time: 0.02, feedback: 0.25 });
    line.step(i === 0 || i === 1000 ? 1 : 0, i === 0 ? 1 : 0, echo);
    if (Math.abs(echo[0]) > 1e-6) heard.push([i, Number(echo[0].toFixed(4)), Number(echo[1].toFixed(4))]);
  }
  // 441 frames apart at first, at half the level each time; both channels from the first input.
  assert.deepEqual(heard.slice(0, 2), [[441, 1, 1], [882, 0.5, 0.5]]);
  // From frame 1000 the line reads 882 frames back, so it replays what it wrote then.
  assert.ok(heard.some(([i]) => i === 1882), JSON.stringify(heard));
});

test('a room takes the defaults, changes only for a setting that differs, and rebuilds with defaults', () => {
  const defaults = { size: 2, fade: 0.1, lp: 15000, dim: 1000 };
  const first = nextRoom(null, { room: 0.5 });
  assert.deepEqual(first, defaults);
  assert.equal(nextRoom(first, { room: 0.2 }), first, 'leaving settings out is no change');
  assert.equal(nextRoom(first, { roomsize: 2 }), first, 'the same size is no change');
  const big = nextRoom(first, { roomsize: 8, roomlp: 4000 });
  assert.deepEqual(big, { ...defaults, size: 8, lp: 4000 });
  assert.equal(nextRoom(big, { roomsize: 8 }), big);
  // superdough rebuilds with the event's settings and the defaults for the rest, not the old ones
  assert.deepEqual(nextRoom(big, { roomfade: 0.5 }), { ...defaults, fade: 0.5 });
  assert.notEqual(roomKey(big), roomKey(first));
  assert.equal(roomKey({ ...big }), roomKey(big));
});

test("the impulse response lasts 1.5 times the room's size and falls 60 dB over its size", () => {
  const room = { size: 1, fade: 0.1, lp: 0, dim: 0 }; // lp 0: no lowpass, as in superdough
  const [left, right] = reverbImpulse(room, sampleRate);
  assert.equal(left.length, 1.5 * sampleRate);
  assert.ok(left[0] === 0, 'it fades in from silence');
  const rms = (data, from, to) => {
    let sum = 0;
    const [a, b] = [Math.round(from * sampleRate), Math.round(to * sampleRate)];
    for (let i = a; i < b; i++) sum += data[i] * data[i];
    return Math.sqrt(sum / (b - a));
  };
  // From 0.2 s to 1.2 s: one size, 60 dB
  const fall = 20 * Math.log10(rms(left, 1.15, 1.25) / rms(left, 0.15, 0.25));
  assert.ok(Math.abs(fall + 60) < 1.5, `fell ${fall.toFixed(1)} dB`);
  assert.notDeepEqual(left.slice(0, 1000), right.slice(0, 1000), 'the two channels are different noise');
  assert.deepEqual(reverbImpulse(room, sampleRate)[0].slice(0, 5000), left.slice(0, 5000), 'the same room every time');
  // The lowpass glides from lp down to dim, so the end of the tail is duller than its start.
  const [filtered] = reverbImpulse({ size: 1, fade: 0.1, lp: 15000, dim: 500 }, sampleRate);
  const crossings = (data, from, to) => {
    let n = 0;
    for (let i = Math.round(from * sampleRate); i < Math.round(to * sampleRate); i++) if ((data[i - 1] < 0) !== (data[i] < 0)) n++;
    return n / (to - from);
  };
  assert.ok(crossings(filtered, 1.1, 1.4) < crossings(filtered, 0.15, 0.4) / 4);
});

test('the convolver scale is the one a ConvolverNode applies to a normalized impulse response', async () => {
  const ir = reverbImpulse({ size: 0.2, fade: 0.05, lp: 8000, dim: 1000 }, sampleRate);
  const native = await renderNative([impulse()], ir[0].length, (ctx, source) => {
    const buffer = ctx.createBuffer(2, ir[0].length, sampleRate);
    ir.forEach((data, ch) => buffer.copyToChannel(data, ch));
    const convolver = ctx.createConvolver();
    convolver.buffer = buffer;
    source.connect(convolver);
    return convolver;
  }, 2);
  const scale = convolverScale(ir, sampleRate);
  for (const ch of [0, 1]) {
    const error = maxError(native[ch], ir[ch].map((x) => x * scale));
    assert.ok(error < 1e-6, `channel ${ch}: off by ${error}`);
  }
});

test('the stream convolver matches direct convolution, however its input is cut up', () => {
  const random = mulberry32(7);
  const noise = (n) => Float32Array.from({ length: n }, () => random() * 2 - 1);
  const ir = [noise(3000), noise(3000)];
  const length = 20000;
  const input = [new Float32Array(length), new Float32Array(length)];
  // Two bursts with silence between them and after
  for (const [from, to] of [[0, 5000], [12000, 12500]]) {
    input[0].set(noise(to - from), from);
    input[1].set(noise(to - from), from);
  }
  const direct = input.map((x, ch) => {
    const y = new Float64Array(length);
    for (let i = 0; i < length; i++) {
      if (x[i] === 0) continue;
      for (let j = 0; j < ir[ch].length && i + j < length; j++) y[i + j] += x[i] * ir[ch][j];
    }
    return y;
  });
  for (const block of [256, 1024, 4096]) {
    const convolver = makeStreamConvolver(ir, 0.5, block);
    const out = [new Float64Array(length + block), new Float64Array(length + block)];
    const emitted = [];
    const emit = (offset, left, right) => {
      emitted.push(offset);
      for (let j = 0; j < left.length; j++) {
        out[0][offset + j] += left[j];
        out[1][offset + j] += right[j];
      }
    };
    const sizes = [1, 7, 300, 5000, 33, 1024, 999];
    for (let i = 0, k = 0; i < length; k++) {
      const n = Math.min(sizes[k % sizes.length], length - i);
      convolver.write(input[0].subarray(i, i + n), input[1].subarray(i, i + n), emit);
      i += n;
    }
    convolver.flush(emit);
    for (const ch of [0, 1]) {
      const error = maxError(out[ch], direct[ch].map((y) => y * 0.5), length);
      assert.ok(error < 1e-4, `block ${block}, channel ${ch}: off by ${error}`);
    }
    // Past the second burst's tail, and the block that still holds it, nothing is emitted.
    assert.ok(emitted.every((offset) => offset < 12500 + 3000 + block), `block ${block}: emitted ${emitted}`);
    if (block === 256) assert.ok(emitted.length < length / block - 20, `block ${block}: emitted ${emitted.length}`);
  }
});
