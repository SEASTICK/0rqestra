// A small Buffer for the browser: the parts of Node's Buffer that the desktop's main-process code uses
// (from, alloc, concat, byteLength, toString in utf8, base64, base64url, hex and latin1).
export type BufferEncoding = "utf8" | "utf-8" | "base64" | "base64url" | "hex" | "latin1" | "binary" | "ascii" | "utf16le";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function base64ToBytes(text: string): Uint8Array {
  const clean = text.replace(/[^A-Za-z0-9+/_-]/g, "").replace(/-/g, "+").replace(/_/g, "/");
  const padded = clean + "=".repeat((4 - (clean.length % 4)) % 4);
  const s = atob(padded);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

function bytesToBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function encode(text: string, encoding: BufferEncoding = "utf8"): Uint8Array {
  switch (encoding) {
    case "base64":
    case "base64url":
      return base64ToBytes(text);
    case "hex": {
      const out = new Uint8Array(Math.floor(text.length / 2));
      for (let i = 0; i < out.length; i++) out[i] = parseInt(text.slice(i * 2, i * 2 + 2), 16);
      return out;
    }
    case "latin1":
    case "binary":
    case "ascii": {
      const out = new Uint8Array(text.length);
      for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xff;
      return out;
    }
    default:
      return encoder.encode(text);
  }
}

// Node's Buffer.from takes an encoding where Uint8Array.from takes a map function, so the static sides differ.
// @ts-expect-error -- the same difference as in Node's own Buffer
export class Buffer extends Uint8Array {
  static override from(value: string | ArrayLike<number> | ArrayBuffer | ArrayBufferView, encodingOrOffset?: BufferEncoding | number, length?: number): Buffer {
    if (typeof value === "string") return Buffer.wrap(encode(value, (encodingOrOffset as BufferEncoding) ?? "utf8"));
    if (value instanceof ArrayBuffer) return new Buffer(value, (encodingOrOffset as number) ?? 0, length ?? value.byteLength - ((encodingOrOffset as number) ?? 0));
    if (ArrayBuffer.isView(value)) return Buffer.wrap(new Uint8Array(value.buffer, value.byteOffset, value.byteLength).slice());
    return Buffer.wrap(Uint8Array.from(value as ArrayLike<number>));
  }
  private static wrap(bytes: Uint8Array): Buffer {
    return new Buffer(bytes.buffer as ArrayBuffer, bytes.byteOffset, bytes.byteLength);
  }
  static alloc(size: number, fill = 0): Buffer {
    const b = new Buffer(size);
    if (fill) b.fill(fill);
    return b;
  }
  static allocUnsafe(size: number): Buffer {
    return new Buffer(size);
  }
  static isBuffer(value: unknown): value is Buffer {
    return value instanceof Buffer;
  }
  static isEncoding(encoding: string): boolean {
    return ["utf8", "utf-8", "base64", "base64url", "hex", "latin1", "binary", "ascii"].includes(encoding);
  }
  static byteLength(value: string | ArrayBufferView | ArrayBuffer, encoding?: BufferEncoding): number {
    if (typeof value === "string") return encode(value, encoding).length;
    return value.byteLength;
  }
  static concat(list: readonly Uint8Array[], total?: number): Buffer {
    const length = total ?? list.reduce((n, b) => n + b.length, 0);
    const out = Buffer.alloc(length);
    let at = 0;
    for (const b of list) {
      if (at >= length) break;
      out.set(b.subarray(0, length - at), at);
      at += b.length;
    }
    return out;
  }
  static compare(a: Uint8Array, b: Uint8Array): number {
    for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i]! < b[i]! ? -1 : 1;
    return a.length === b.length ? 0 : a.length < b.length ? -1 : 1;
  }
  override toString(encoding: BufferEncoding = "utf8", start = 0, end = this.length): string {
    const view = this.subarray(start, end);
    switch (encoding) {
      case "base64":
        return bytesToBase64(view);
      case "base64url":
        return bytesToBase64(view).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
      case "hex":
        return Array.from(view, (b) => b.toString(16).padStart(2, "0")).join("");
      case "latin1":
      case "binary":
      case "ascii":
        return Array.from(view, (b) => String.fromCharCode(b)).join("");
      default:
        return decoder.decode(view);
    }
  }
  toJSON(): { type: "Buffer"; data: number[] } {
    return { type: "Buffer", data: Array.from(this) };
  }
  equals(other: Uint8Array): boolean {
    return Buffer.compare(this, other) === 0;
  }
  override subarray(start?: number, end?: number): Buffer {
    const view = super.subarray(start, end);
    return new Buffer(view.buffer as ArrayBuffer, view.byteOffset, view.byteLength);
  }
  override slice(start?: number, end?: number): Buffer {
    return this.subarray(start, end);
  }
  write(text: string, offset = 0): number {
    const bytes = encoder.encode(text);
    this.set(bytes.subarray(0, this.length - offset), offset);
    return Math.min(bytes.length, this.length - offset);
  }
  readUInt32BE(offset = 0): number {
    return new DataView(this.buffer, this.byteOffset).getUint32(offset);
  }
  writeUInt32BE(value: number, offset = 0): number {
    new DataView(this.buffer, this.byteOffset).setUint32(offset, value);
    return offset + 4;
  }
  copy(target: Uint8Array, targetStart = 0, sourceStart = 0, sourceEnd = this.length): number {
    const part = this.subarray(sourceStart, sourceEnd);
    target.set(part, targetStart);
    return part.length;
  }
}

export default { Buffer };
