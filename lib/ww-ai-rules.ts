import { createHash } from 'node:crypto';

export const CHUNK_BYTES = 512 * 1024;
export const MAX_BYTES = 12 * 1024 * 1024;
export const digest = (b: string | Buffer) => createHash('sha256').update(b).digest('hex');
export const uuid = (s: unknown): s is string => typeof s === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(s);
export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}
export function ensure(ok: unknown, code: string, message: string, status = 400): asserts ok {
  if (!ok) throw new ApiError(status, code, message);
}
export function text(value: unknown, limit = 20000) {
  ensure(typeof value === 'string' && value.length <= limit, 'invalid_text', 'Invalid text / Texto no válido.');
  return value;
}
export function sortoutMeasurement(gross: unknown, tare: unknown, unit: unknown, confirmed: unknown) {
  const blank = (v: unknown) => v === null || v === undefined || v === '';
  if (blank(gross) && blank(tare)) {
    ensure(!confirmed, 'weight_required', 'Confirm the weight and unit / Confirma el peso y la unidad.');
    return { gross: null, tare: null, net: null, unit: null, confirmed: false };
  }
  ensure(!blank(gross) && !blank(tare), 'weight_required', 'Enter gross and tare / Ingresa peso bruto y tara.');
  const g = Number(gross), t = Number(tare);
  ensure(Number.isFinite(g) && Number.isFinite(t) && g >= t && t >= 0 && g <= 1e9,
    'invalid_weight', 'Gross must be at least tare / El peso bruto debe ser mayor o igual a la tara.');
  ensure(['kg','g','lb','oz'].includes(String(unit)), 'invalid_unit', 'Confirm the unit / Confirma la unidad.');
  ensure(Math.abs(g * 1e6 - Math.round(g * 1e6)) < 0.01 && Math.abs(t * 1e6 - Math.round(t * 1e6)) < 0.01,
    'precision', 'Use up to six decimal places / Usa hasta seis decimales.');
  const gi = Math.round(g * 1e6), ti = Math.round(t * 1e6);
  return { gross: gi / 1e6, tare: ti / 1e6, net: (gi - ti) / 1e6, unit: String(unit), confirmed: confirmed === true };
}
export function disposition(reason: string) {
  return /contamin|mold|mould|pest|foreign|unsafe|moho|plaga|extrañ|extranj|inocui|hongo|metal|glass|vidrio/i.test(reason) ? 'safety_hold' : 'review';
}
export function validMedia(kind: string, mime: string, bytes: Buffer) {
  const ascii = bytes.subarray(0,32).toString('latin1');
  if (kind === 'photo') {
    return mime === 'image/jpeg' && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
      || mime === 'image/png' && bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))
      || mime === 'image/webp' && ascii.startsWith('RIFF') && ascii.slice(8,12) === 'WEBP'
      || ['image/heic','image/heif'].includes(mime) && ascii.slice(4,8) === 'ftyp';
  }
  if (kind === 'audio' || kind === 'video') {
    return /^(audio|video)\/(webm|ogg|mp4|mpeg|wav|x-wav|x-m4a|quicktime)$/.test(mime)
      && (bytes.subarray(0,4).equals(Buffer.from([26,69,223,163])) || ascii.startsWith('OggS')
        || ascii.slice(4,8) === 'ftyp' || ascii.startsWith('RIFF') && ascii.slice(8,12) === 'WAVE'
        || ascii.startsWith('ID3') || bytes[0] === 255 && (bytes[1] & 224) === 224);
  }
  return false;
}
export function byteRange(value: string | null, total: number) {
  if (!value) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(value);
  ensure(m && (m[1] || m[2]), 'range', 'Invalid byte range', 416);
  const start = m[1] ? Number(m[1]) : Math.max(0, total - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(total - 1, Number(m[2])) : total - 1;
  ensure(Number.isSafeInteger(start) && Number.isSafeInteger(end) && start <= end && start < total,
    'range', 'Invalid byte range', 416);
  return { start, end };
}
export function easternDay(day:string) {
  ensure(/^\d{4}-\d{2}-\d{2}$/.test(day) && !Number.isNaN(Date.parse(day)), 'date','Invalid date');
  const midnight=(d:string)=>{
    const probe=new Date(d+'T12:00:00Z');
    const offset=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',timeZoneName:'shortOffset'}).formatToParts(probe).find(p=>p.type==='timeZoneName')?.value;
    const match=/GMT([+-])(\d{1,2})(?::(\d{2}))?/.exec(offset || '');
    ensure(match,'timezone','Could not determine Eastern time',503);
    return new Date(d+'T00:00:00'+match[1]+match[2].padStart(2,'0')+':'+(match[3] || '00')).toISOString();
  };
  const next=new Date(Date.parse(day+'T12:00:00Z')+86400000).toISOString().slice(0,10);
  // Determine offset at the actual local midnight, including DST transition dates.
  const exact=(d:string)=>{
    let candidate=midnight(d);
    const local=new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',hour:'2-digit',hourCycle:'h23'}).format(new Date(candidate));
    if(local==='23')candidate=new Date(Date.parse(candidate)+3600000).toISOString();
    if(local==='01')candidate=new Date(Date.parse(candidate)-3600000).toISOString();
    return candidate;
  };
  return {start:exact(day),end:exact(next)};
}
