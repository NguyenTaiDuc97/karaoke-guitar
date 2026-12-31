/**
 * Thư viện thế bấm guitar thật 6 dây (dây chuẩn E-A-D-G-B-E) và đổi tông -6..+6 nửa cung.
 * Chuyển trực tiếp từ logic Giai đoạn 1 đã kiểm thử đạt 100%.
 */

export const STANDARD_TUNING = [40, 45, 50, 55, 59, 64] as const;

export const NOTE_NAMES_SHARP = [
  "C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B",
] as const;

export const NOTE_NAMES_FLAT = [
  "C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B",
] as const;

export const NOTE_TO_PC: Record<string, number> = {
  C: 0, "B#": 0,
  "C#": 1, Db: 1,
  D: 2,
  "D#": 3, Eb: 3,
  E: 4, Fb: 4,
  F: 5, "E#": 5,
  "F#": 6, Gb: 6,
  G: 7,
  "G#": 8, Ab: 8,
  A: 9,
  "A#": 10, Bb: 10,
  B: 11, Cb: 11,
};

export const QUALITY_INTERVALS: Record<string, readonly number[]> = {
  "": [0, 4, 7],
  m: [0, 3, 7],
  "7": [0, 4, 7, 10],
  m7: [0, 3, 7, 10],
  maj7: [0, 4, 7, 11],
  sus2: [0, 2, 7],
  sus4: [0, 5, 7],
  dim: [0, 3, 6],
};

const CHORD_RE = /^([A-G][#b]?)(maj7|m7|sus2|sus4|dim|m|7)?(?:\/([A-G][#b]?))?$/;

export type FretTuple = readonly [
  number | null,
  number | null,
  number | null,
  number | null,
  number | null,
  number | null,
];

export interface GuitarVoicing {
  symbol: string;
  frets: FretTuple;
  bassString: number;
}

export function voicingMidiNotes(v: GuitarVoicing): (number | null)[] {
  return v.frets.map((fret, idx) => (fret === null ? null : STANDARD_TUNING[idx] + fret));
}

export function voicingActiveMidiNotes(v: GuitarVoicing): number[] {
  return voicingMidiNotes(v).filter((n): n is number => n !== null);
}

export function voicingBassMidi(v: GuitarVoicing): number {
  const note = voicingMidiNotes(v)[v.bassString];
  if (note === null) {
    throw new Error(`Dây bass ${v.bassString} bị tắt trong thế bấm ${v.symbol}`);
  }
  return note;
}

export function voicingTrebleStrings(v: GuitarVoicing): [number, number, number] {
  const notes = voicingMidiNotes(v);
  if (notes[3] !== null && notes[4] !== null && notes[5] !== null) {
    return [3, 4, 5];
  }
  const active = notes
    .map((n, i) => (n !== null && i !== v.bassString ? i : -1))
    .filter((i) => i >= 0);
  while (active.length < 3) {
    active.push(active[active.length - 1] ?? v.bassString);
  }
  const len = active.length;
  return [active[len - 3], active[len - 2], active[len - 1]];
}

export function voicingFretSpan(v: GuitarVoicing): number {
  const pressed = v.frets.filter((f): f is number => f !== null && f > 0);
  if (pressed.length === 0) return 0;
  return Math.max(...pressed) - Math.min(...pressed);
}

const OPEN_VOICINGS: Record<string, { frets: FretTuple; bass: number }> = {
  // Trưởng
  "0:": { frets: [null, 3, 2, 0, 1, 0], bass: 1 },      // C
  "2:": { frets: [null, null, 0, 2, 3, 2], bass: 2 },   // D
  "4:": { frets: [0, 2, 2, 1, 0, 0], bass: 0 },         // E
  "5:": { frets: [1, 3, 3, 2, 1, 1], bass: 0 },         // F
  "7:": { frets: [3, 2, 0, 0, 0, 3], bass: 0 },         // G
  "9:": { frets: [null, 0, 2, 2, 2, 0], bass: 1 },      // A
  "11:": { frets: [null, 2, 4, 4, 4, 2], bass: 1 },     // B
  // Thứ
  "9:m": { frets: [null, 0, 2, 2, 1, 0], bass: 1 },     // Am
  "2:m": { frets: [null, null, 0, 2, 3, 1], bass: 2 },  // Dm
  "4:m": { frets: [0, 2, 2, 0, 0, 0], bass: 0 },        // Em
  "11:m": { frets: [null, 2, 4, 4, 3, 2], bass: 1 },    // Bm
  // Bảy
  "0:7": { frets: [null, 3, 2, 3, 1, 0], bass: 1 },
  "2:7": { frets: [null, null, 0, 2, 1, 2], bass: 2 },
  "4:7": { frets: [0, 2, 0, 1, 0, 0], bass: 0 },
  "7:7": { frets: [3, 2, 0, 0, 0, 1], bass: 0 },
  "9:7": { frets: [null, 0, 2, 0, 2, 0], bass: 1 },
  "11:7": { frets: [null, 2, 1, 2, 0, 2], bass: 1 },
  // Thứ 7
  "9:m7": { frets: [null, 0, 2, 0, 1, 0], bass: 1 },
  "2:m7": { frets: [null, null, 0, 2, 1, 1], bass: 2 },
  "4:m7": { frets: [0, 2, 0, 0, 0, 0], bass: 0 },
  // Trưởng 7
  "0:maj7": { frets: [null, 3, 2, 0, 0, 0], bass: 1 },
  "2:maj7": { frets: [null, null, 0, 2, 2, 2], bass: 2 },
  "5:maj7": { frets: [null, null, 3, 2, 1, 0], bass: 2 },
  "7:maj7": { frets: [3, 2, 0, 0, 0, 2], bass: 0 },
  "9:maj7": { frets: [null, 0, 2, 1, 2, 0], bass: 1 },
  // Sus2 / Sus4
  "2:sus2": { frets: [null, null, 0, 2, 3, 0], bass: 2 },
  "9:sus2": { frets: [null, 0, 2, 2, 0, 0], bass: 1 },
  "2:sus4": { frets: [null, null, 0, 2, 3, 3], bass: 2 },
  "4:sus4": { frets: [0, 2, 2, 2, 0, 0], bass: 0 },
  "9:sus4": { frets: [null, 0, 2, 2, 3, 0], bass: 1 },
};

const E_SHAPE_BARRE: Record<string, FretTuple> = {
  "": [0, 2, 2, 1, 0, 0],
  m: [0, 2, 2, 0, 0, 0],
  "7": [0, 2, 0, 1, 0, 0],
  m7: [0, 2, 0, 0, 0, 0],
  maj7: [0, null, 1, 1, 0, null],
  sus4: [0, 2, 2, 2, 0, 0],
};

const A_SHAPE_BARRE: Record<string, FretTuple> = {
  "": [null, 0, 2, 2, 2, 0],
  m: [null, 0, 2, 2, 1, 0],
  "7": [null, 0, 2, 0, 2, 0],
  m7: [null, 0, 2, 0, 1, 0],
  maj7: [null, 0, 2, 1, 2, 0],
  sus2: [null, 0, 2, 2, 0, 0],
  sus4: [null, 0, 2, 2, 3, 0],
  dim: [null, 0, 1, 2, 1, null],
};

export interface ParsedChord {
  rootPc: number;
  quality: string;
  bassPc: number | null;
}

export function parseChordSymbol(symbol: string): ParsedChord | null {
  const cleaned = symbol.trim();
  if (!cleaned || ["N", "NC", "NONE", "-"].includes(cleaned.toUpperCase())) {
    return null;
  }
  const norm = cleaned
    .replace(":maj", "")
    .replace(":min", "m")
    .replace("min", "m")
    .replace(/maj(?!7)/g, "");
  const m = CHORD_RE.exec(norm);
  if (!m) {
    throw new Error(`Không nhận diện được ký hiệu hợp âm: '${symbol}'`);
  }
  const [, rootName, quality = "", bassName] = m;
  return {
    rootPc: NOTE_TO_PC[rootName],
    quality,
    bassPc: bassName ? NOTE_TO_PC[bassName] : null,
  };
}

export function formatChordSymbol(
  rootPc: number,
  quality: string,
  bassPc: number | null = null,
  preferFlat = false,
): string {
  const names = preferFlat ? NOTE_NAMES_FLAT : NOTE_NAMES_SHARP;
  const r = ((rootPc % 12) + 12) % 12;
  let text = `${names[r]}${quality}`;
  if (bassPc !== null) {
    const b = ((bassPc % 12) + 12) % 12;
    if (b !== r) text += `/${names[b]}`;
  }
  return text;
}

export function transposeChord(symbol: string, semitones: number, preferFlat = false): string {
  if (!Number.isInteger(semitones) || semitones < -6 || semitones > 6) {
    throw new Error("Mức đổi tông phải là số nguyên từ -6 đến +6 nửa cung.");
  }
  const parsed = parseChordSymbol(symbol);
  if (!parsed) return "N";
  const newRoot = (((parsed.rootPc + semitones) % 12) + 12) % 12;
  const newBass =
    parsed.bassPc !== null ? (((parsed.bassPc + semitones) % 12) + 12) % 12 : null;
  return formatChordSymbol(newRoot, parsed.quality, newBass, preferFlat);
}

function shiftShape(shape: FretTuple, fret: number): FretTuple {
  return shape.map((f) => (f === null ? null : f + fret)) as unknown as FretTuple;
}

export function getGuitarVoicing(symbol: string): GuitarVoicing | null {
  const parsed = parseChordSymbol(symbol);
  if (!parsed) return null;
  const { rootPc, quality } = parsed;

  const open = OPEN_VOICINGS[`${rootPc}:${quality}`];
  if (open) {
    return { symbol, frets: open.frets, bassString: open.bass };
  }

  const eFret = (((rootPc - 4) % 12) + 12) % 12;
  const aFret = (((rootPc - 9) % 12) + 12) % 12;
  const candidates: Array<{ fret: number; frets: FretTuple; bass: number }> = [];

  if (quality in E_SHAPE_BARRE && eFret >= 1 && eFret <= 7) {
    candidates.push({ fret: eFret, frets: shiftShape(E_SHAPE_BARRE[quality], eFret), bass: 0 });
  }
  if (quality in A_SHAPE_BARRE && aFret >= 1 && aFret <= 8) {
    candidates.push({ fret: aFret, frets: shiftShape(A_SHAPE_BARRE[quality], aFret), bass: 1 });
  }

  if (candidates.length === 0) {
    if (quality in A_SHAPE_BARRE) {
      candidates.push({ fret: aFret, frets: shiftShape(A_SHAPE_BARRE[quality], aFret), bass: 1 });
    } else if (quality in E_SHAPE_BARRE) {
      candidates.push({ fret: eFret, frets: shiftShape(E_SHAPE_BARRE[quality], eFret), bass: 0 });
    } else {
      const fbQual = quality.startsWith("m") ? "m" : "";
      return getGuitarVoicing(formatChordSymbol(rootPc, fbQual));
    }
  }

  candidates.sort((a, b) => a.fret - b.fret);
  return { symbol, frets: candidates[0].frets, bassString: candidates[0].bass };
}
