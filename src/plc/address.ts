import { PlcTag } from './types';

/**
 * Physical S7-300 CPU 314C-2 PN/DP Digital I/O mapping for the DHU lab bench:
 * K1..K8  -> %I136.0 .. %I136.7
 * K9..K16 -> %I137.0 .. %I137.7
 * DO 0..7 -> %Q136.0 .. %Q136.7
 * DO 8..15 -> %Q137.0 .. %Q137.7
 */
export const PHYSICAL_INPUTS = [
  { key: 'I136.0', addr: '%I136.0', label: 'K1', byte: 136, bit: 0 },
  { key: 'I136.1', addr: '%I136.1', label: 'K2', byte: 136, bit: 1 },
  { key: 'I136.2', addr: '%I136.2', label: 'K3', byte: 136, bit: 2 },
  { key: 'I136.3', addr: '%I136.3', label: 'K4', byte: 136, bit: 3 },
  { key: 'I136.4', addr: '%I136.4', label: 'K5', byte: 136, bit: 4 },
  { key: 'I136.5', addr: '%I136.5', label: 'K6', byte: 136, bit: 5 },
  { key: 'I136.6', addr: '%I136.6', label: 'K7', byte: 136, bit: 6 },
  { key: 'I136.7', addr: '%I136.7', label: 'K8', byte: 136, bit: 7 },
  { key: 'I137.0', addr: '%I137.0', label: 'K9', byte: 137, bit: 0 },
  { key: 'I137.1', addr: '%I137.1', label: 'K10', byte: 137, bit: 1 },
  { key: 'I137.2', addr: '%I137.2', label: 'K11', byte: 137, bit: 2 },
  { key: 'I137.3', addr: '%I137.3', label: 'K12', byte: 137, bit: 3 },
  { key: 'I137.4', addr: '%I137.4', label: 'K13', byte: 137, bit: 4 },
  { key: 'I137.5', addr: '%I137.5', label: 'K14', byte: 137, bit: 5 },
  { key: 'I137.6', addr: '%I137.6', label: 'K15', byte: 137, bit: 6 },
  { key: 'I137.7', addr: '%I137.7', label: 'K16', byte: 137, bit: 7 },
] as const;

export const PHYSICAL_OUTPUTS = [
  { key: 'Q136.0', addr: '%Q136.0', label: 'DO 0.0', byte: 136, bit: 0 },
  { key: 'Q136.1', addr: '%Q136.1', label: 'DO 0.1', byte: 136, bit: 1 },
  { key: 'Q136.2', addr: '%Q136.2', label: 'DO 0.2', byte: 136, bit: 2 },
  { key: 'Q136.3', addr: '%Q136.3', label: 'DO 0.3', byte: 136, bit: 3 },
  { key: 'Q136.4', addr: '%Q136.4', label: 'DO 0.4', byte: 136, bit: 4 },
  { key: 'Q136.5', addr: '%Q136.5', label: 'DO 0.5', byte: 136, bit: 5 },
  { key: 'Q136.6', addr: '%Q136.6', label: 'DO 0.6', byte: 136, bit: 6 },
  { key: 'Q136.7', addr: '%Q136.7', label: 'DO 0.7', byte: 136, bit: 7 },
  { key: 'Q137.0', addr: '%Q137.0', label: 'DO 1.0', byte: 137, bit: 0 },
  { key: 'Q137.1', addr: '%Q137.1', label: 'DO 1.1', byte: 137, bit: 1 },
  { key: 'Q137.2', addr: '%Q137.2', label: 'DO 1.2', byte: 137, bit: 2 },
  { key: 'Q137.3', addr: '%Q137.3', label: 'DO 1.3', byte: 137, bit: 3 },
  { key: 'Q137.4', addr: '%Q137.4', label: 'DO 1.4', byte: 137, bit: 4 },
  { key: 'Q137.5', addr: '%Q137.5', label: 'DO 1.5', byte: 137, bit: 5 },
  { key: 'Q137.6', addr: '%Q137.6', label: 'DO 1.6', byte: 137, bit: 6 },
  { key: 'Q137.7', addr: '%Q137.7', label: 'DO 1.7', byte: 137, bit: 7 },
] as const;

export const CLOCK_MEMORY_BITS = [
  { bit: 0, periodMs: 100, freqHz: '10 Hz', desc: '0.1s 周期 (50ms亮/灭)' },
  { bit: 1, periodMs: 200, freqHz: '5 Hz', desc: '0.2s 周期 (100ms亮/灭)' },
  { bit: 2, periodMs: 400, freqHz: '2.5 Hz', desc: '0.4s 周期 (200ms亮/灭)' },
  { bit: 3, periodMs: 500, freqHz: '2 Hz', desc: '0.5s 周期 (250ms亮/灭)' },
  { bit: 4, periodMs: 800, freqHz: '1.25 Hz', desc: '0.8s 周期 (400ms亮/灭)' },
  { bit: 5, periodMs: 1000, freqHz: '1 Hz', desc: '1.0s 周期 (500ms亮/灭)' },
  { bit: 6, periodMs: 1600, freqHz: '0.625 Hz', desc: '1.6s 周期 (800ms亮/灭)' },
  { bit: 7, periodMs: 2000, freqHz: '0.5 Hz', desc: '2.0s 周期 (1s亮/灭)' },
] as const;

export type ParsedAddress =
  | { area: 'I' | 'Q' | 'M'; bitKey: string; byte: number; bit: number }
  | { area: 'MW'; wordKey: string; byte: number }
  | { area: 'TIMER_Q'; dbName: string }
  | { area: 'TIMER_ET'; dbName: string }
  | { area: 'COUNTER_Q'; dbName: string }
  | { area: 'COUNTER_CV'; dbName: string }
  | { area: 'LITERAL_INT'; value: number }
  | { area: 'INVALID'; raw: string };

/** Strip surrounding quotes if present */
export function stripQuotes(s: string): string {
  const t = s.trim();
  if (t.startsWith('"') && t.endsWith('"') && t.length >= 2) {
    return t.slice(1, -1);
  }
  return t;
}

/** Normalize address to canonical %I136.0 / %MW10 form if it looks like an address */
export function normalizeAddress(raw: string): string {
  const t = raw.trim().toUpperCase();
  const mBit = t.match(/^%?([IQM])(\d+)\.([0-7])$/);
  if (mBit) return `%${mBit[1]}${mBit[2]}.${mBit[3]}`;
  const mWord = t.match(/^%?MW(\d+)$/);
  if (mWord) return `%MW${mWord[1]}`;
  return raw.trim();
}

/** Resolve an operand (tag name, address, timer/counter member, or integer literal) */
export function resolveOperand(
  rawOperand: string,
  tags: PlcTag[]
): ParsedAddress {
  const raw = rawOperand.trim();
  if (!raw) return { area: 'INVALID', raw };

  // Member access like "T1".Q, T1.Q, T1.ET, C1.Q, C1.CV
  const memberMatch = raw.match(/^"?([^".]+)"?\.(Q|ET|CV)$/i);
  if (memberMatch) {
    const dbName = memberMatch[1].trim();
    const field = memberMatch[2].toUpperCase();
    if (field === 'ET') return { area: 'TIMER_ET', dbName };
    if (field === 'CV') return { area: 'COUNTER_CV', dbName };
    // For .Q, could be Timer or Counter — check prefix or handle dynamically
    if (/^C/i.test(dbName)) return { area: 'COUNTER_Q', dbName };
    return { area: 'TIMER_Q', dbName };
  }

  // Integer literal (including negative)
  if (/^-?\d+$/.test(raw)) {
    return { area: 'LITERAL_INT', value: parseInt(raw, 10) };
  }

  // Time literal as ms for compare
  if (/^T#/i.test(raw)) {
    return { area: 'LITERAL_INT', value: parseTimeLiteral(raw) };
  }

  // Lookup in tag table first (strip quotes)
  const cleanName = stripQuotes(raw);
  const tag = tags.find(
    (t) =>
      t.name.toLowerCase() === cleanName.toLowerCase() ||
      normalizeAddress(t.address).toUpperCase() === normalizeAddress(cleanName).toUpperCase()
  );
  const addrStr = tag ? tag.address.trim().toUpperCase() : cleanName.toUpperCase();

  // Bit address: %I136.0, I136.0, %Q136.1, %M100.0
  const mBit = addrStr.match(/^%?([IQM])(\d+)\.([0-7])$/);
  if (mBit) {
    const area = mBit[1] as 'I' | 'Q' | 'M';
    const byte = parseInt(mBit[2], 10);
    const bit = parseInt(mBit[3], 10);
    return { area, bitKey: `${area}${byte}.${bit}`, byte, bit };
  }

  // Word address: %MW10, MW10
  const mWord = addrStr.match(/^%?MW(\d+)$/);
  if (mWord) {
    const byte = parseInt(mWord[1], 10);
    return { area: 'MW', wordKey: `MW${byte}`, byte };
  }

  return { area: 'INVALID', raw };
}

/** Parse Siemens IEC TIME literals like T#10s, T#500ms, T#1m30s, T#2s500ms, or plain ms number */
export function parseTimeLiteral(str: string): number {
  const s = str.trim();
  if (!s) return 0;
  if (/^\d+$/.test(s)) return parseInt(s, 10);
  const body = s.replace(/^T#/i, '').toLowerCase();
  let total = 0;
  const regex = /(\d+(?:\.\d+)?)(ms|s|m|h)/g;
  let match: RegExpExecArray | null;
  let matched = false;
  while ((match = regex.exec(body)) !== null) {
    matched = true;
    const val = parseFloat(match[1]);
    const unit = match[2];
    if (unit === 'ms') total += val;
    else if (unit === 's') total += val * 1000;
    else if (unit === 'm') total += val * 60000;
    else if (unit === 'h') total += val * 3600000;
  }
  return matched ? Math.round(total) : 0;
}

/** Format milliseconds back into Siemens TIME format e.g. T#3s400ms or T#10s */
export function formatTimeMs(ms: number): string {
  const clamped = Math.max(0, Math.round(ms));
  if (clamped === 0) return 'T#0ms';
  const m = Math.floor(clamped / 60000);
  const remM = clamped % 60000;
  const s = Math.floor(remM / 1000);
  const remS = remM % 1000;
  let out = 'T#';
  if (m > 0) out += `${m}m`;
  if (s > 0) out += `${s}s`;
  if (remS > 0 || (m === 0 && s === 0)) out += `${remS}ms`;
  return out;
}

/** Format display header (address + tag name) just like TIA Portal */
export function getOperandDisplay(
  rawOperand: string,
  tags: PlcTag[]
): { address: string; symbol: string } {
  const raw = rawOperand.trim();
  if (!raw) return { address: '<??>', symbol: '' };

  // Member access e.g. T1.Q or "T1".Q
  const memberMatch = raw.match(/^"?([^".]+)"?\.(Q|ET|CV)$/i);
  if (memberMatch) {
    return {
      address: `%DB`,
      symbol: `"${memberMatch[1]}".${memberMatch[2].toUpperCase()}`,
    };
  }

  const clean = stripQuotes(raw);
  const byName = tags.find((t) => t.name.toLowerCase() === clean.toLowerCase());
  if (byName) {
    return { address: normalizeAddress(byName.address), symbol: `"${byName.name}"` };
  }
  const norm = normalizeAddress(clean);
  const byAddr = tags.find(
    (t) => normalizeAddress(t.address).toUpperCase() === norm.toUpperCase()
  );
  if (byAddr) {
    return { address: normalizeAddress(byAddr.address), symbol: `"${byAddr.name}"` };
  }
  return { address: norm, symbol: '' };
}
