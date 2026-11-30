/**
 * String length → note. Like a real string, frequency is inversely proportional to length.
 * Notes are snapped to the major pentatonic scale so any combination of strings sounds consonant.
 */

/** A string 30% of the frame width long plays A3 (220 Hz). */
const REF_LENGTH = 0.3;
const REF_FREQ = 220;
const MIN_MIDI = 36; // C2
const MAX_MIDI = 88; // E6

/** Pentatonic scale degrees from C: C D E G A. */
const SCALE = [0, 2, 4, 7, 9];
const NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

export interface Note {
  midi: number;
  freq: number;
  name: string;
}

const midiToFreq = (m: number) => 440 * 2 ** ((m - 69) / 12);

function snapToScale(midi: number): number {
  let best = Math.round(midi);
  let bestD = Infinity;
  for (let m = Math.floor(midi) - 3; m <= Math.ceil(midi) + 3; m++) {
    if (!SCALE.includes(((m % 12) + 12) % 12)) continue;
    const d = Math.abs(m - midi);
    if (d < bestD) {
      bestD = d;
      best = m;
    }
  }
  return best;
}

/** lengthNorm is the on-screen string length divided by the frame width. */
export function noteForLength(lengthNorm: number): Note {
  const freq = (REF_FREQ * REF_LENGTH) / Math.max(lengthNorm, 1e-3);
  const raw = 69 + 12 * Math.log2(freq / 440);
  const midi = Math.min(MAX_MIDI, Math.max(MIN_MIDI, snapToScale(raw)));
  return { midi, freq: midiToFreq(midi), name: `${NAMES[midi % 12]}${Math.floor(midi / 12) - 1}` };
}
