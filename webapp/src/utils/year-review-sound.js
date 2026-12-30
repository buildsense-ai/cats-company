// Zero-asset procedural WebAudio soundscape for CatsCo's 2026 Annual Letter.
// Synthesizes a soft 3s room impulse response, filtered paper-air page turns,
// and warm E-major pentatonic harmonic chimes without shipping binary audio blobs.

const PENTATONIC_HZ = [329.63, 369.99, 415.30, 493.88, 554.37, 659.26];
const DETAIL_HZ = [329.63, 246.94, 369.99, 493.88, 277.18, 415.30, 554.37];

function createNoiseBuffer(ctx, seconds, decayingImpulse) {
  const sampleRate = ctx.sampleRate || 44100;
  const length = Math.max(1, Math.floor(sampleRate * seconds));
  const buffer = ctx.createBuffer(decayingImpulse ? 2 : 1, length, sampleRate);
  for (let ch = 0; ch < buffer.numberOfChannels; ch += 1) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < length; i += 1) {
      const t = i / length;
      const env = decayingImpulse ? ((1 - t) ** 2.8) * (i < 320 ? i / 320 : 1) : 1;
      data[i] = (Math.random() * 2 - 1) * env * (decayingImpulse ? 0.42 : 0.7);
    }
  }
  return buffer;
}

function buildAudioGraph(ctx) {
  const master = ctx.createGain();
  master.gain.value = 0;

  const convolver = ctx.createConvolver();
  convolver.buffer = createNoiseBuffer(ctx, 2.6, true);
  const wetGain = ctx.createGain();
  wetGain.gain.value = 0.38;
  convolver.connect(wetGain);
  wetGain.connect(master);

  const compressor = ctx.createDynamicsCompressor();
  compressor.threshold.value = -14;
  compressor.ratio.value = 5;
  compressor.knee.value = 10;
  master.connect(compressor);
  compressor.connect(ctx.destination);

  const air = createNoiseBuffer(ctx, 1.5, false);
  const bass = ctx.createGain();
  bass.gain.value = 0;
  bass.connect(master);

  const drones = [];
  [
    [41.203, 0.34],
    [82.407, 0.78],
    [164.814, 0.09],
  ].forEach(([freq, level]) => {
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.value = freq;
    const g = ctx.createGain();
    g.gain.value = level;
    osc.connect(g);
    g.connect(bass);
    osc.start();
    drones.push(osc);
  });

  return {
    master,
    room: convolver,
    bass,
    air,
    drones,
  };
}

export function createLetterSoundEngine() {
  let ctx = null;
  let graph = null;
  let lastTurnAt = -1;
  let lastDetailAt = -1;
  let activeStops = [];

  const stopScheduled = () => {
    activeStops.forEach((fn) => {
      try {
        fn();
      } catch {
        // Ignore already-stopped nodes.
      }
    });
    activeStops = [];
    if (ctx && graph) {
      try {
        const now = ctx.currentTime;
        graph.bass.gain.cancelScheduledValues(now);
        graph.bass.gain.setTargetAtTime(0, now, 0.08);
      } catch {
        // Ignore audio state errors.
      }
    }
  };

  const close = () => {
    stopScheduled();
    const current = ctx;
    ctx = null;
    graph = null;
    lastTurnAt = -1;
    lastDetailAt = -1;
    if (current && current.state !== 'closed') {
      Promise.resolve(current.close?.()).catch(() => {});
    }
  };

  const ensureContext = () => {
    if (typeof window === 'undefined') return null;
    const AudioCtor = window.AudioContext || window.webkitAudioContext;
    if (typeof AudioCtor !== 'function') return null;
    try {
      if (!ctx) {
        ctx = new AudioCtor();
      }
      if (ctx.state === 'suspended') {
        Promise.resolve(ctx.resume?.()).catch(() => {});
      }
      if (!graph) {
        graph = buildAudioGraph(ctx);
      }
      return ctx;
    } catch {
      close();
      return null;
    }
  };

  const setVolume = (level) => {
    const clamped = Math.max(0, Math.min(1, Number(level) || 0));
    if (ctx && graph) {
      try {
        graph.master.gain.setTargetAtTime(clamped, ctx.currentTime, 0.02);
      } catch {
        // Ignore audio timing errors.
      }
    }
    if (clamped === 0) stopScheduled();
  };

  const playTurn = (step = 1, volume = 0.45, scene = '', beats = []) => {
    if (!volume || (typeof document !== 'undefined' && document.hidden)) return;
    const audio = ensureContext();
    if (!audio || !graph) return;

    setVolume(volume);
    const now = audio.currentTime;
    if (now - lastTurnAt < 0.14 && scene !== 'atlas') return;
    lastTurnAt = now;
    stopScheduled();

    const startAt = now + 0.01;
    const bus = audio.createGain();
    bus.connect(graph.master);
    bus.connect(graph.room);

    const isAtlas = scene === 'atlas';
    graph.bass.gain.cancelScheduledValues(now);
    graph.bass.gain.setTargetAtTime(isAtlas ? 0.045 : 0.06, startAt, 0.4);
    graph.bass.gain.setTargetAtTime(0, startAt + (isAtlas ? 3.0 : 5.2), 1.1);

    const scheduleVoice = (sourceNode, outNode, offset, attack, decay, peak, pan = 0) => {
      const t0 = startAt + offset;
      const env = audio.createGain();
      env.gain.setValueAtTime(0.00001, t0);
      env.gain.linearRampToValueAtTime(peak, t0 + attack);
      env.gain.exponentialRampToValueAtTime(0.00001, t0 + decay);

      let tail = env;
      if (typeof audio.createStereoPanner === 'function') {
        const panner = audio.createStereoPanner();
        panner.pan.value = Math.max(-1, Math.min(1, pan));
        env.connect(panner);
        tail = panner;
      }
      outNode.connect(env);
      tail.connect(bus);
      sourceNode.start(t0);
      sourceNode.stop(t0 + decay + 0.03);
      activeStops.push(() => sourceNode.stop());
    };

    const scheduleTone = (hz, offset, peak, pan = 0, customDecay) => {
      const osc = audio.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = hz;
      const attack = customDecay ? 0.016 : (isAtlas ? 0.34 : 0.11);
      const decay = customDecay ?? (isAtlas ? 3.8 : 2.3);
      scheduleVoice(osc, osc, offset, attack, decay, peak, pan);
    };

    // Bandpass paper-air rustle
    const noise = audio.createBufferSource();
    noise.buffer = graph.air;
    const filter = audio.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = 0.75;
    filter.frequency.setValueAtTime(step < 0 ? 2050 : 490, startAt);
    filter.frequency.exponentialRampToValueAtTime(
      step < 0 ? 460 : 2380,
      startAt + (isAtlas ? 0.7 : 0.25),
    );
    noise.connect(filter);
    scheduleVoice(
      noise,
      filter,
      0,
      isAtlas ? 0.55 : 0.1,
      isAtlas ? 1.45 : 0.56,
      isAtlas ? 0.095 : 0.042,
      0.22 * Math.sign(step || 1),
    );

    if (isAtlas) {
      scheduleTone(493.88, 0.54, 0.052, -0.22);
      scheduleTone(739.99, 0.82, 0.038, 0.30);
      scheduleTone(987.77, 1.08, 0.030, 0.12);
      scheduleTone(1108.73, 1.42, 0.021, -0.38);
      return;
    }

    const baseIdx = step < 0 ? 1 : 3;
    scheduleTone(PENTATONIC_HZ[baseIdx], 0.08, 0.036, step < 0 ? -0.18 : 0.18);
    if (scene === 'cover' || scene === 'poster') {
      scheduleTone(PENTATONIC_HZ[5], 0.32, 0.026, 0.12);
    }

    if (Array.isArray(beats) && beats.length > 0) {
      beats.slice(0, 6).forEach((beatSec, i) => {
        const offset = Math.max(0.2, Math.min(8, Number(beatSec) || 0));
        const ratio = beats.length === 1 ? 1 : i / (beats.length - 1);
        const hz = PENTATONIC_HZ[Math.round(ratio * (PENTATONIC_HZ.length - 1))];
        const pan = -0.36 + 0.72 * ratio;
        scheduleTone(hz, offset, 0.032, pan, 1.45);
      });
    }
  };

  const playDetail = (pitchIndex = 0, volume = 0.45, { unlock = false } = {}) => {
    if (!volume) return;
    if (typeof document !== 'undefined' && document.hidden) return;
    const audio = unlock ? ensureContext() : ctx;
    if (!audio || !graph || (!unlock && audio.state !== 'running')) return;
    const now = audio.currentTime;
    if (!unlock && (now - lastDetailAt < 0.18 || now - lastTurnAt < 0.2)) return;
    lastDetailAt = now;
    setVolume(volume);

    const idx = Math.abs(Math.trunc(pitchIndex)) % DETAIL_HZ.length;
    const hz = DETAIL_HZ[idx];

    let dest = graph.master;
    if (typeof audio.createStereoPanner === 'function') {
      const panner = audio.createStereoPanner();
      panner.pan.value = idx === 0 ? 0 : (idx <= 3 ? -0.22 : 0.22);
      panner.connect(graph.master);
      panner.connect(graph.room);
      dest = panner;
    }

    const noise = audio.createBufferSource();
    noise.buffer = graph.air;
    const filter = audio.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(hz * 3.8, now);
    filter.frequency.exponentialRampToValueAtTime(hz * 1.65, now + 0.15);
    const nGain = audio.createGain();
    nGain.gain.setValueAtTime(0.00001, now);
    nGain.gain.linearRampToValueAtTime(0.028, now + 0.03);
    nGain.gain.exponentialRampToValueAtTime(0.00001, now + 0.22);
    noise.connect(filter);
    filter.connect(nGain);
    nGain.connect(dest);
    noise.start(now);
    noise.stop(now + 0.24);

    const osc = audio.createOscillator();
    osc.type = 'sine';
    osc.frequency.value = hz;
    const oGain = audio.createGain();
    oGain.gain.setValueAtTime(0.00001, now);
    oGain.gain.linearRampToValueAtTime(0.021, now + 0.05);
    oGain.gain.exponentialRampToValueAtTime(0.00001, now + 0.48);
    osc.connect(oGain);
    oGain.connect(dest);
    osc.start(now);
    osc.stop(now + 0.5);
  };

  return {
    playTurn,
    playDetail,
    setVolume,
    release: stopScheduled,
    close,
  };
}
