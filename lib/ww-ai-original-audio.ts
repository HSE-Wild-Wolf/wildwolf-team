import { types } from "node:util";
import { CHUNK_BYTES, MAX_BYTES, digest, validMedia } from "./ww-ai-rules";

const typedArrayPrototype = Object.getPrototypeOf(Uint8Array.prototype);
const typedArrayLength = Object.getOwnPropertyDescriptor(typedArrayPrototype, "byteLength")!.get!;
const typedArrayBuffer = Object.getOwnPropertyDescriptor(typedArrayPrototype, "buffer")!.get!;
const typedArrayOffset = Object.getOwnPropertyDescriptor(typedArrayPrototype, "byteOffset")!.get!;

type Descriptor = { mimeType: string; byteLength: number; sha256: string };
function dataRecord(value: unknown, keys: readonly string[]): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || types.isProxy(value) ||
    Object.getPrototypeOf(value) !== Object.prototype || Reflect.ownKeys(value).length !== keys.length) return null;
  const result: Record<string, unknown> = {};
  for (const key of keys) {
    const property = Object.getOwnPropertyDescriptor(value, key);
    if (!property || !Object.hasOwn(property, "value")) return null;
    result[key] = property.value;
  }
  return result;
}

// MIME-specific signature policy extracted unchanged from the voice producer.
// These signatures do not establish codec support, complete decoding or speech quality.
function audioContainer(bytes: Buffer, mime: string): boolean {
  const start = bytes.subarray(0, 16).toString("latin1");
  if (/\/(?:x-)?wav$/.test(mime)) return start.startsWith("RIFF") && start.slice(8, 12) === "WAVE";
  if (/\/(?:mp4|x-m4a)$/.test(mime)) return start.slice(4, 8) === "ftyp";
  if (mime === "audio/webm") return bytes.subarray(0, 4).equals(Buffer.from([26, 69, 223, 163]));
  if (mime === "audio/ogg") return start.startsWith("OggS");
  return mime === "audio/mpeg" && (start.startsWith("ID3") || bytes[0] === 255 && (bytes[1] & 224) === 224);
}

/** No authority, transport, storage mutation or ASR. Verify the current bounded original. */
export function assembleVerifiedOriginalAudio(descriptor: unknown, chunks: unknown): Buffer | null {
  try {
    const value = dataRecord(descriptor, ["mimeType", "byteLength", "sha256"]);
    if (!value || typeof value.mimeType !== "string" ||
      !/^audio\/(webm|ogg|mp4|mpeg|wav|x-wav|x-m4a)$/.test(value.mimeType) ||
      !Number.isSafeInteger(value.byteLength) || (value.byteLength as number) <= 0 ||
      (value.byteLength as number) > MAX_BYTES || typeof value.sha256 !== "string" ||
      !/^[a-f0-9]{64}$/.test(value.sha256)) return null;
    const metadata = value as Descriptor;
    if (!chunks || typeof chunks !== "object" || types.isProxy(chunks) ||
      !Array.isArray(chunks) || chunks.length === 0 || chunks.length > MAX_BYTES / CHUNK_BYTES) return null;
    const parts: Buffer[] = [];
    let total = 0;
    for (let index = 0; index < chunks.length; index++) {
      const item = Object.getOwnPropertyDescriptor(chunks, String(index));
      if (!item || !Object.hasOwn(item, "value")) return null;
      const row = dataRecord(item.value, ["seq", "data"]);
      if (!row || row.seq !== index || !row.data || typeof row.data !== "object" ||
        types.isProxy(row.data) || !(row.data instanceof Uint8Array)) return null;
      const length = typedArrayLength.call(row.data) as number;
      if (length === 0 || length > CHUNK_BYTES || total + length > metadata.byteLength) return null;
      const bytes = Buffer.from(new Uint8Array(typedArrayBuffer.call(row.data), typedArrayOffset.call(row.data), length));
      total += bytes.length;
      parts.push(bytes);
    }
    if (total !== metadata.byteLength) return null;
    const bytes = Buffer.concat(parts, total);
    return digest(bytes) === metadata.sha256 && validMedia("audio", metadata.mimeType, bytes) &&
      audioContainer(bytes, metadata.mimeType) ? bytes : null;
  } catch { return null; }
}
