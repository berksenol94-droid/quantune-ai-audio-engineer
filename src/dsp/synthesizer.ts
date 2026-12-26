import type { GenreId, StereoBuffer } from './types';

export interface DemoTrackPreset {
  id: string;
  title: string;
  subtitle: string;
  genreHint: GenreId;
  bpm: number;
  musicalKey: string;
  engineeredIssues: string;
}

export const DEMO_TRACK_PRESETS: DemoTrackPreset[] = [
  {
    id: 'first-light-benchmark',
    title: 'FIRST LIGHT (Diagnostic Benchmark)',
    subtitle: '122 BPM · A Minor · Faz ~0.79 · Dengeli Stereo · Vokal Doğallığı & 250–500 Hz Koruma Testi',
    genreHint: 'melodic-house',
    bpm: 122,
    musicalKey: 'A Minor',
    engineeredIssues: 'Sağlıklı 0.786 faz korelasyonu, vokal varlığı ve doğal 250–500 Hz gövde — gereksiz EQ/genişletme regresyon testi',
  },
  {
    id: 'deep-house-clipped',
    title: 'Midnight Warehouse (Deep House)',
    subtitle: '122 BPM · A Minor · Clipping + 240 Hz Çamur + 1.85 kHz Rezonans',
    genreHint: 'deep-house',
    bpm: 122,
    musicalKey: 'A Minor',
    engineeredIssues: 'Dijital clipping (+2.2 dB), alt-orta çamurlaşma (240 Hz) ve keskin rezonans tepesi',
  },
  {
    id: 'afro-house-harsh',
    title: 'Savanna Pulse (Afro House)',
    subtitle: '120 BPM · D Minor · Sert 6.8 kHz Sibilans + Sub Rumble + Düşük Seviye',
    genreHint: 'afro-house',
    bpm: 120,
    musicalKey: 'D Minor',
    engineeredIssues: 'Sert üst-orta perküsyon parlaması (6.8 kHz), 24 Hz alt gürültü ve düşük LUFS',
  },
  {
    id: 'arabic-deep-phase',
    title: 'Bosphorus Mirage (Arabic Deep House)',
    subtitle: '118 BPM · E Phrygian · Faz Uyumsuzluğu + Dengesiz L/R Stereo',
    genreHint: 'arabic-deep-house',
    bpm: 118,
    musicalKey: 'E Minor',
    engineeredIssues: 'Ters fazlı geniş pad bileşeni, düşük mono uyumluluk ve L/R seviye dengesizliği',
  },
  {
    id: 'melodic-house-quiet',
    title: 'Horizon Drift (Melodic House)',
    subtitle: '124 BPM · F Minor · Master Edilmemiş Düşük Headroom (-20 LUFS)',
    genreHint: 'melodic-house',
    bpm: 124,
    musicalKey: 'F Minor',
    engineeredIssues: 'Çok düşük ortalama loudness, zayıf transient vuruşu ve dar stereo görüntü',
  },
  {
    id: 'organic-house-warm',
    title: 'Desert Breeze (Organic House)',
    subtitle: '114 BPM · G Minor · Sıcak Akustik Gövde + Doğal DR ~12',
    genreHint: 'organic-house',
    bpm: 114,
    musicalKey: 'G Minor',
    engineeredIssues: 'Doğal akustik tını ve yüksek dinamik aralık — gereksiz EQ ve sıkıştırma koruma testi',
  },
];

// Deterministic PRNG so demo tracks and unit tests are 100% reproducible
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Generates a realistic 6-second 44.1 kHz musical stereo test signal with authentic
 * kicks, basslines, chords, percussion, and realistic mixing/mastering issues.
 */
export function synthesizeDemoTrack(presetId: string, durationSec = 6.0, sampleRate = 44100): StereoBuffer {
  const numSamples = Math.round(durationSec * sampleRate);
  const left = new Float32Array(numSamples);
  const right = new Float32Array(numSamples);
  const rand = mulberry32(presetId.split('').reduce((acc, ch) => acc * 31 + ch.charCodeAt(0), 17));

  const preset = DEMO_TRACK_PRESETS.find((p) => p.id === presetId) ?? DEMO_TRACK_PRESETS[0];
  const beatDur = 60 / preset.bpm;

  // Chord root frequencies (Hz)
  const chordMap: Record<string, number[]> = {
    'first-light-benchmark': [220, 261.63, 329.63, 392.0],    // Am7 warm vocal-balanced mix
    'deep-house-clipped': [220, 261.63, 329.63, 392.0],       // Am7
    'afro-house-harsh': [146.83, 174.61, 220.0, 261.63],      // Dm7
    'arabic-deep-phase': [164.81, 174.61, 207.65, 246.94],    // E Phrygian Dominant
    'melodic-house-quiet': [174.61, 207.65, 261.63, 311.13],  // Fm7
    'organic-house-warm': [196.0, 233.08, 293.66, 349.23],    // Gm7 warm acoustic
  };
  const chord = chordMap[preset.id] ?? chordMap['deep-house-clipped'];
  const subFreq = chord[0] / 4; // ~41-55 Hz

  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate;
    const beatPos = (t % beatDur) / beatDur;
    const barPos = (t % (beatDur * 4)) / (beatDur * 4);
    const step16 = Math.floor((t % (beatDur * 4)) / (beatDur * 0.25));

    // 1. Punchy 4-on-the-floor kick drum (pitch sweep 150 Hz -> 48 Hz)
    const kickEnv = Math.exp(-beatPos * 9.5);
    const kickPitch = 48 + 108 * Math.exp(-beatPos * 26);
    const kick = Math.sin(2 * Math.PI * kickPitch * (beatPos * beatDur)) * kickEnv * 0.56;

    // 2. Bassline (offbeat / rolling pattern)
    const bassNote = step16 % 4 === 2 ? subFreq * 1.122 : subFreq;
    const bassEnv = 0.55 + 0.45 * Math.sin(Math.PI * ((beatPos + 0.5) % 1));
    const bass =
      (Math.sin(2 * Math.PI * bassNote * t) * 0.72 +
        Math.sin(2 * Math.PI * bassNote * 2 * t) * 0.24) *
      bassEnv *
      0.34;

    // 3. Chord stab / synth pad
    const chordEnv = 0.35 + 0.35 * Math.exp(-((barPos * 4) % 1.5) * 4);
    let padL = 0;
    let padR = 0;
    for (let c = 0; c < chord.length; c++) {
      const f = chord[c];
      const detune = 1 + (c - 1.5) * 0.0022;
      padL += Math.sin(2 * Math.PI * f * t + c * 0.4) * 0.085;
      padR += Math.sin(2 * Math.PI * f * detune * t + c * 0.9) * 0.085;
    }
    padL *= chordEnv;
    padR *= chordEnv;

    // 4. Hi-hat / shaker percussion on 16th/8th grid
    const hatGate = step16 % 2 === 1 ? Math.exp(-((t % (beatDur * 0.5)) / (beatDur * 0.5)) * 18) : 0.1;
    const noise = (rand() * 2 - 1) * hatGate;
    const hatTone = Math.sin(2 * Math.PI * 7600 * t) * 0.35 + noise * 0.65;

    // 5. Lead / vocal formant texture
    const melodyHz = chord[step16 % chord.length] * 2;
    const vocalFormant =
      (Math.sin(2 * Math.PI * melodyHz * t) * 0.5 +
        Math.sin(2 * Math.PI * (melodyHz * 2.5) * t) * 0.22) *
      Math.exp(-((t % (beatDur * 0.5)) / (beatDur * 0.5)) * 5.5) *
      0.16;

    let l = kick + bass + padL + vocalFormant * 0.9 + hatTone * 0.12;
    let r = kick + bass + padR + vocalFormant * 1.05 + hatTone * 0.11;

    // Inject authentic per-preset acoustic issues for the engines to detect and fix:
    if (preset.id === 'first-light-benchmark') {
      // Realistic modern melodic/vocal mix: phase ~0.786, healthy stereo (~34%), natural 250-500 Hz warmth,
      // clear vocal presence, gentle headroom (-13.5 LUFS) — should NOT be scooped in 250-500 Hz or widened!
      const warmBody = Math.sin(2 * Math.PI * 330 * t) * 0.085 * chordEnv;
      const vocalMid =
        (Math.sin(2 * Math.PI * 880 * t) * 0.11 +
          Math.sin(2 * Math.PI * 3200 * t) * 0.045 +
          Math.sin(2 * Math.PI * 7200 * t) * 0.025) *
        (0.5 + 0.5 * Math.sin(2 * Math.PI * 1.5 * t));
      const stereoAir = Math.sin(2 * Math.PI * 640 * t + 0.5) * 0.082;
      l = (kick * 0.72 + bass * 0.78 + padL * 0.8 + warmBody + vocalMid + stereoAir + hatTone * 0.09) * 0.68;
      r = (kick * 0.72 + bass * 0.78 + padR * 0.8 + warmBody + vocalMid - stereoAir + hatTone * 0.09) * 0.68;
    } else if (preset.id === 'deep-house-clipped') {
      // 240 Hz muddy build-up + 1850 Hz narrow resonance + digital clipping
      const mud = Math.sin(2 * Math.PI * 240 * t) * 0.28;
      const resonance = Math.sin(2 * Math.PI * 1850 * t) * 0.24;
      l = (l + mud + resonance) * 1.48;
      r = (r + mud + resonance) * 1.48;
      // Hard digital clip at ±1.0
      l = Math.max(-1, Math.min(1, l));
      r = Math.max(-1, Math.min(1, r));
    } else if (preset.id === 'afro-house-harsh') {
      // Excessive 6.8 kHz harsh/sibilant energy + 22 Hz DC/sub rumble + quiet level
      const harsh = Math.sin(2 * Math.PI * 6800 * t) * (0.22 + 0.18 * hatGate);
      const rumble = Math.sin(2 * Math.PI * 22 * t) * 0.16;
      const hiss = (rand() * 2 - 1) * 0.014;
      l = (l + harsh + rumble + hiss) * 0.42;
      r = (r + harsh + rumble + hiss) * 0.44;
    } else if (preset.id === 'arabic-deep-phase') {
      // Wide inverted-phase stereo component + L/R imbalance
      const wideOud = Math.sin(2 * Math.PI * (melodyHz * 1.5) * t) * 0.28;
      const invertedPad = padR * 2.1;
      l = (kick * 0.8 + bass * 0.8 + padL + wideOud + invertedPad) * 0.72;
      r = (kick * 0.8 + bass * 0.8 - invertedPad - wideOud * 0.85 + hatTone * 0.12) * 0.56;
    } else if (preset.id === 'melodic-house-quiet') {
      // Clean but unmastered very quiet mix (-20 LUFS) with narrow stereo
      const mono = (l + r) * 0.5;
      l = mono * 0.28;
      r = mono * 0.28;
    } else if (preset.id === 'organic-house-warm') {
      // Warm acoustic low-mid body, gentle kick, sparse hats, natural dynamic range
      const acousticBody =
        (Math.sin(2 * Math.PI * 293.66 * t) * 0.14 +
          Math.sin(2 * Math.PI * 392.0 * t) * 0.12 +
          Math.sin(2 * Math.PI * 587.33 * t) * 0.06) *
        (0.45 + 0.55 * Math.exp(-((barPos * 2) % 1) * 3.5));
      const softAir = Math.sin(2 * Math.PI * 587.33 * t + 0.6) * 0.055;
      l = (kick * 0.52 + bass * 0.48 + padL * 0.72 + acousticBody + softAir + hatTone * 0.04) * 0.72;
      r = (kick * 0.52 + bass * 0.48 + padR * 0.72 + acousticBody - softAir + hatTone * 0.04) * 0.72;
    }

    left[i] = l;
    right[i] = r;
  }

  return {
    left,
    right,
    sampleRate,
    duration: numSamples / sampleRate,
  };
}

/**
 * Generates a clean synthetic reference signal strictly for Reference Matching tests.
 * Never replaces user-uploaded audio files.
 */
export function synthesizeGenreReference(genre: GenreId, durationSec = 4.0, sampleRate = 44100): StereoBuffer {
  const numSamples = Math.round(durationSec * sampleRate);
  const left = new Float32Array(numSamples);
  const right = new Float32Array(numSamples);
  const rand = mulberry32(genre.length * 101 + 77);
  const bpm =
    genre === 'arabic-deep-house'
      ? 118
      : genre === 'afro-house'
        ? 120
        : genre === 'melodic-house'
          ? 124
          : genre === 'organic-house'
            ? 114
            : 122;
  const beatDur = 60 / bpm;

  const subWeight = genre === 'deep-house' || genre === 'arabic-deep-house' ? 0.42 : 0.36;
  const highWeight = genre === 'afro-house' || genre === 'melodic-house' ? 0.14 : 0.10;
  const widthFactor = genre === 'melodic-house' || genre === 'organic-house' ? 0.32 : 0.22;

  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate;
    const beatPos = (t % beatDur) / beatDur;
    const kick = Math.sin(2 * Math.PI * (50 + 95 * Math.exp(-beatPos * 24)) * (beatPos * beatDur)) * Math.exp(-beatPos * 10) * 0.45;
    const sub = Math.sin(2 * Math.PI * 55 * t) * subWeight * (0.5 + 0.5 * Math.sin(Math.PI * ((beatPos + 0.5) % 1)));
    const mid = (Math.sin(2 * Math.PI * 440 * t) + Math.sin(2 * Math.PI * 660 * t)) * 0.08;
    const side = Math.sin(2 * Math.PI * 880 * t + 0.7) * widthFactor * 0.14;
    const air = (rand() * 2 - 1) * highWeight * Math.exp(-((t % (beatDur * 0.5)) / (beatDur * 0.5)) * 12);

    const l = Math.tanh((kick + sub + mid + side + air) * 1.18) * 0.85;
    const r = Math.tanh((kick + sub + mid - side + air) * 1.18) * 0.85;
    left[i] = l;
    right[i] = r;
  }

  return { left, right, sampleRate, duration: numSamples / sampleRate };
}

/**
 * Synthesizes acoustically distinct test signals for all 5 house genres + Unknown/Hybrid
 * to rigorously test multi-feature genre classification (BPM, kick/bass, percussion/groove,
 * spectral/Hijaz modality, vocal/instrument texture, and stereo width).
 * Supports `bpmOverride` so genre separation can also be verified at identical BPMs.
 */
export function synthesizeGenreTestTrack(
  genre: GenreId,
  options?: { bpmOverride?: number; durationSec?: number; sampleRate?: number }
): StereoBuffer {
  const durationSec = options?.durationSec ?? 6.0;
  const sampleRate = options?.sampleRate ?? 44100;
  const numSamples = Math.round(durationSec * sampleRate);
  const left = new Float32Array(numSamples);
  const right = new Float32Array(numSamples);
  const rand = mulberry32(genre.split('').reduce((acc, ch) => acc * 37 + ch.charCodeAt(0), 91));

  const defaultBpm: Record<GenreId, number> = {
    'deep-house': 122,
    'afro-house': 120,
    'arabic-deep-house': 118,
    'melodic-house': 124,
    'organic-house': 114,
    'unknown-hybrid': 92,
  };
  const bpm = options?.bpmOverride ?? defaultBpm[genre];
  const beatDur = 60 / bpm;

  // Deterministic band-limited noise state for shaker / percussive filtering
  let prevNoise = 0;

  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate;
    const beatPos = (t % beatDur) / beatDur;
    const barPos = (t % (beatDur * 4)) / (beatDur * 4);
    const step16 = Math.floor((t % (beatDur * 4)) / (beatDur * 0.25));
    const subStepPos = ((t % (beatDur * 0.25)) / (beatDur * 0.25));

    const white = rand() * 2 - 1;
    const hpNoise = white - prevNoise * 0.88; // bright crisp shaker/hat noise
    prevNoise = white;

    let l = 0;
    let r = 0;

    if (genre === 'deep-house') {
      // Deep House: smooth deep sub (48-55 Hz), warm Am7 chords (220/261.6/329.6/392), steady 4/4 kick, restrained hats, moderate club stereo (~30%)
      const kickEnv = Math.exp(-beatPos * 10.5);
      const kick = Math.sin(2 * Math.PI * (46 + 85 * Math.exp(-beatPos * 25)) * (beatPos * beatDur)) * kickEnv * 0.44;
      const subFreq = step16 % 8 < 4 ? 48.99 : 55.0; // G1 / A1 deep sub
      const sub = Math.sin(2 * Math.PI * subFreq * t) * 0.44 * (0.65 + 0.35 * Math.sin(Math.PI * ((beatPos + 0.5) % 1)));
      const chordEnv = 0.4 + 0.4 * Math.exp(-((barPos * 2) % 1) * 4.5);
      const chordL =
        (Math.sin(2 * Math.PI * 220 * t) * 0.11 +
          Math.sin(2 * Math.PI * 261.63 * t) * 0.1 +
          Math.sin(2 * Math.PI * 329.63 * t) * 0.09 +
          Math.sin(2 * Math.PI * 392.0 * t) * 0.07) *
        chordEnv;
      const chordR =
        (Math.sin(2 * Math.PI * 220 * t + 0.35) * 0.11 +
          Math.sin(2 * Math.PI * 261.63 * t - 0.3) * 0.1 +
          Math.sin(2 * Math.PI * 329.63 * t + 0.45) * 0.09 +
          Math.sin(2 * Math.PI * 392.0 * t - 0.35) * 0.07) *
        chordEnv;
      const hatEnv = step16 % 4 === 2 ? Math.exp(-subStepPos * 12) : 0.03;
      const hat = hpNoise * hatEnv * 0.09;
      l = (kick + sub + chordL + hat) * 0.72;
      r = (kick + sub + chordR + hat * 0.95) * 0.72;
    } else if (genre === 'afro-house') {
      // Afro House: punchy 75-110 Hz kick & conga, dense syncopated 16th-note shakers/claves (high percussion & offbeat groove!), D minor pentatonic/chant
      const kickEnv = Math.exp(-beatPos * 14.0);
      const kick = Math.sin(2 * Math.PI * (68 + 110 * Math.exp(-beatPos * 32)) * (beatPos * beatDur)) * kickEnv * 0.56;
      const sub = Math.sin(2 * Math.PI * 58.27 * t) * 0.24 * Math.exp(-((t % (beatDur * 0.5)) / (beatDur * 0.5)) * 4.0);
      // Syncopated Afro clave / conga pattern (steps 0, 3, 6, 10, 12, 14)
      const congaSteps = [0, 3, 6, 10, 12, 14];
      const congaHit = congaSteps.includes(step16) ? Math.exp(-subStepPos * 14) : 0;
      const congaFreq = step16 % 2 === 0 ? 196 : 261.63;
      const conga = Math.sin(2 * Math.PI * (congaFreq + 60 * Math.exp(-subStepPos * 25)) * (subStepPos * beatDur * 0.25)) * congaHit * 0.28;
      // Dense 16th-note offbeat shakers + bright woodblock/rim
      const shakerAcc = step16 % 2 === 1 ? 1.0 : step16 % 4 === 2 ? 0.85 : 0.32;
      const shakerEnv = Math.exp(-subStepPos * 10) * shakerAcc;
      const shakerL = (hpNoise * 0.22 + Math.sin(2 * Math.PI * 3400 * t) * 0.06) * shakerEnv;
      const shakerR = (hpNoise * 0.19 + Math.sin(2 * Math.PI * 3800 * t + 0.8) * 0.06) * shakerEnv;
      // D minor rhythmic stab (D4, F4, A4, C5)
      const stabHit = step16 % 4 === 3 ? Math.exp(-subStepPos * 8) : 0.12;
      const stab = (Math.sin(2 * Math.PI * 293.66 * t) + Math.sin(2 * Math.PI * 349.23 * t) + Math.sin(2 * Math.PI * 440 * t)) * 0.045 * stabHit;
      l = (kick + sub + conga * 1.1 + shakerL + stab) * 0.72;
      r = (kick + sub + conga * 0.85 + shakerR + stab * 0.9) * 0.72;
    } else if (genre === 'arabic-deep-house') {
      // Arabic Deep House: E Hijaz (Phrygian Dominant: E, F, G#, A, B, C, D) oud/vocal lead + deep sub + moderate darbuka/shaker + wide stereo (~44%)
      const kickEnv = Math.exp(-beatPos * 10.5);
      const kick = Math.sin(2 * Math.PI * (49 + 92 * Math.exp(-beatPos * 26)) * (beatPos * beatDur)) * kickEnv * 0.45;
      const sub = Math.sin(2 * Math.PI * 41.20 * t) * 0.39 * (0.62 + 0.38 * Math.sin(Math.PI * ((beatPos + 0.5) % 1))); // E1 sub
      // Explicit E Hijaz melody highlighting E4(329.63), F4(349.23), G#4(415.30), A4(440), B4(493.88), C5(523.25)
      const hijazNotes = [
        329.63, 349.23, 415.30, 440.00,
        415.30, 349.23, 329.63, 493.88,
        523.25, 415.30, 349.23, 329.63,
        415.30, 440.00, 349.23, 329.63,
      ];
      const noteFreq = hijazNotes[step16 % hijazNotes.length];
      const noteEnv = Math.exp(-subStepPos * 3.8);
      // Oud / expressive vocal formant harmonics with slight vibrato & stereo presence
      const vib = 1 + 0.004 * Math.sin(2 * Math.PI * 5.2 * t);
      const oudCore =
        (Math.sin(2 * Math.PI * noteFreq * vib * t) * 0.22 +
          Math.sin(2 * Math.PI * noteFreq * 2 * vib * t) * 0.11 +
          Math.sin(2 * Math.PI * noteFreq * 3 * vib * t) * 0.05) *
        noteEnv;
      // Sustained Hijaz drone / pad (E3=164.81, F3=174.61, G#3=207.65, B3=246.94) wide stereo
      const droneL =
        Math.sin(2 * Math.PI * 164.81 * t) * 0.08 +
        Math.sin(2 * Math.PI * 207.65 * t) * 0.095 +
        Math.sin(2 * Math.PI * 349.23 * t) * 0.065;
      const droneR =
        Math.sin(2 * Math.PI * 164.81 * t + 0.85) * 0.08 +
        Math.sin(2 * Math.PI * 207.65 * t - 0.95) * 0.095 +
        Math.sin(2 * Math.PI * 349.23 * t + 1.05) * 0.065;
      // Subtle darbuka/shaker pulse
      const darbukaEnv = step16 % 4 === 2 || step16 % 8 === 7 ? Math.exp(-subStepPos * 14) : 0.06;
      const darbuka = hpNoise * darbukaEnv * 0.11;
      l = (kick + sub + oudCore * 1.15 + droneL + darbuka) * 0.72;
      r = (kick + sub + oudCore * 0.85 + droneR + darbuka * 0.9) * 0.72;
    } else if (genre === 'melodic-house') {
      // Melodic House: driving 124 BPM, clean sub + punchy kick, bright high-centroid synth arps + vocal presence (1.5-5 kHz), wide stereo (~44%)
      const kickEnv = Math.exp(-beatPos * 12.0);
      const kick = Math.sin(2 * Math.PI * (55 + 100 * Math.exp(-beatPos * 28)) * (beatPos * beatDur)) * kickEnv * 0.46;
      const sub = Math.sin(2 * Math.PI * 58.27 * t) * 0.30 * (0.55 + 0.45 * Math.sin(Math.PI * ((beatPos + 0.5) % 1)));
      // Bright harmonic synth arp in F minor (F4, Ab4, C5, Eb5, F5, C6)
      const arpNotes = [349.23, 415.30, 523.25, 622.25, 698.46, 523.25, 830.61, 1046.5];
      const arpFreq = arpNotes[step16 % arpNotes.length];
      const arpEnv = Math.exp(-subStepPos * 6.0);
      const arpL =
        (Math.sin(2 * Math.PI * arpFreq * t) * 0.14 +
          Math.sin(2 * Math.PI * arpFreq * 2 * t) * 0.12 +
          Math.sin(2 * Math.PI * arpFreq * 3 * t) * 0.075) *
        arpEnv;
      const arpR =
        (Math.sin(2 * Math.PI * arpFreq * 1.003 * t + 0.9) * 0.14 +
          Math.sin(2 * Math.PI * arpFreq * 2.004 * t - 0.85) * 0.12 +
          Math.sin(2 * Math.PI * arpFreq * 3 * t + 0.7) * 0.075) *
        arpEnv;
      // Expressive vocal-range lead pad (1.2 kHz - 3.6 kHz)
      const lead =
        (Math.sin(2 * Math.PI * 1396.9 * t) * 0.09 +
          Math.sin(2 * Math.PI * 2793.8 * t) * 0.065) *
        (0.5 + 0.5 * Math.sin(2 * Math.PI * 1.2 * t));
      const hat = hpNoise * (step16 % 2 === 1 ? Math.exp(-subStepPos * 14) : 0.14) * 0.13;
      l = (kick + sub + arpL + lead * 1.1 + hat) * 0.7;
      r = (kick + sub + arpR + lead * 0.82 + hat * 0.95) * 0.7;
    } else if (genre === 'organic-house') {
      // Organic House: relaxed 114 BPM, softer kick, warm acoustic low-mid body (260-480 Hz), lower centroid, sparse soft percussion, high DR (~12)
      const kickEnv = Math.exp(-beatPos * 8.5);
      const kick = Math.sin(2 * Math.PI * (52 + 65 * Math.exp(-beatPos * 20)) * (beatPos * beatDur)) * kickEnv * 0.36;
      const sub = Math.sin(2 * Math.PI * 49.0 * t) * 0.18 * (0.4 + 0.6 * Math.exp(-((beatPos + 0.5) % 1) * 3.5));
      // Warm acoustic guitar / handpan body in G minor (G3=196, Bb3=233.08, D4=293.66, F4=349.23, G4=392)
      const bodyEnv = 0.25 + 0.75 * Math.exp(-((t % (beatDur * 2)) / (beatDur * 2)) * 5.0);
      const bodyL =
        (Math.sin(2 * Math.PI * 293.66 * t) * 0.18 +
          Math.sin(2 * Math.PI * 349.23 * t) * 0.15 +
          Math.sin(2 * Math.PI * 392.0 * t) * 0.13 +
          Math.sin(2 * Math.PI * 587.33 * t) * 0.05) *
        bodyEnv;
      const bodyR =
        (Math.sin(2 * Math.PI * 293.66 * t + 0.55) * 0.18 +
          Math.sin(2 * Math.PI * 349.23 * t - 0.5) * 0.15 +
          Math.sin(2 * Math.PI * 392.0 * t + 0.65) * 0.13 +
          Math.sin(2 * Math.PI * 587.33 * t - 0.55) * 0.05) *
        bodyEnv;
      // Very sparse soft brush percussion
      const brush = hpNoise * (step16 % 8 === 4 ? Math.exp(-subStepPos * 16) : 0.01) * 0.045;
      l = (kick + sub + bodyL + brush) * 0.72;
      r = (kick + sub + bodyR + brush) * 0.72;
    } else {
      // Unknown / Hybrid: 92 BPM non-house downtempo / ambient texture
      const slowPulse = Math.exp(-beatPos * 6.0);
      const drone =
        Math.sin(2 * Math.PI * 110 * t) * 0.25 +
        Math.sin(2 * Math.PI * 164.81 * t) * 0.18 +
        Math.sin(2 * Math.PI * 277.18 * t) * 0.12 * slowPulse;
      l = drone * 0.65;
      r = (drone + Math.sin(2 * Math.PI * 330 * t) * 0.08) * 0.65;
    }

    left[i] = l;
    right[i] = r;
  }

  return { left, right, sampleRate, duration: numSamples / sampleRate };
}
