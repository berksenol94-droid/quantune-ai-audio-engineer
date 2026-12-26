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
 * Generates a clean reference-grade target track for Reference Matching tests.
 */
export function synthesizeGenreReference(genre: GenreId, durationSec = 4.0, sampleRate = 44100): StereoBuffer {
  const numSamples = Math.round(durationSec * sampleRate);
  const left = new Float32Array(numSamples);
  const right = new Float32Array(numSamples);
  const rand = mulberry32(genre.length * 101 + 77);
  const bpm = genre === 'arabic-deep-house' ? 118 : genre === 'afro-house' ? 120 : genre === 'melodic-house' ? 124 : 122;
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
