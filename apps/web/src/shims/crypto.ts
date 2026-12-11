// node:crypto for the browser: hashes (sha256, sha512, sha1), random bytes and UUIDs. Signing and key pairs
// belong to desktop-only features (local device keys) and throw a clear error here.
import { sha256, sha512 } from "@noble/hashes/sha2";
import { sha1 } from "@noble/hashes/legacy";
import { hmac } from "@noble/hashes/hmac";
import { Buffer, type BufferEncoding } from "./buffer";

const algorithms = { sha256, sha512, sha1 } as const;
type Algorithm = keyof typeof algorithms;

function pick(name: string): (typeof algorithms)[Algorithm] {
  const algorithm = algorithms[name.toLowerCase().replace("-", "") as Algorithm];
  if (!algorithm) throw new Error(`Hash ${name} is not available in the web app.`);
  return algorithm;
}

const toBytes = (data: string | Uint8Array, encoding?: BufferEncoding): Uint8Array => (typeof data === "string" ? Buffer.from(data, encoding ?? "utf8") : data);

class Hash {
  private readonly state: ReturnType<(typeof algorithms)[Algorithm]["create"]>;
  constructor(algorithm: string) {
    this.state = pick(algorithm).create();
  }
  update(data: string | Uint8Array, encoding?: BufferEncoding): this {
    this.state.update(toBytes(data, encoding));
    return this;
  }
  digest(): Buffer;
  digest(encoding: BufferEncoding): string;
  digest(encoding?: BufferEncoding): Buffer | string {
    const out = Buffer.from(this.state.digest());
    return encoding ? out.toString(encoding) : out;
  }
}

class Hmac {
  private readonly state: ReturnType<typeof hmac.create>;
  constructor(algorithm: string, key: string | Uint8Array) {
    this.state = hmac.create(pick(algorithm), toBytes(key));
  }
  update(data: string | Uint8Array, encoding?: BufferEncoding): this {
    this.state.update(toBytes(data, encoding));
    return this;
  }
  digest(encoding?: BufferEncoding): Buffer | string {
    const out = Buffer.from(this.state.digest());
    return encoding ? out.toString(encoding) : out;
  }
}

export const createHash = (algorithm: string): Hash => new Hash(algorithm);
export const createHmac = (algorithm: string, key: string | Uint8Array): Hmac => new Hmac(algorithm, key);
export const randomUUID = (): string => globalThis.crypto.randomUUID();
export function randomBytes(size: number): Buffer {
  const out = Buffer.alloc(size);
  globalThis.crypto.getRandomValues(out);
  return out;
}
export function randomInt(min: number, max?: number): number {
  const [lo, hi] = max === undefined ? [0, min] : [min, max];
  return lo + Math.floor((globalThis.crypto.getRandomValues(new Uint32Array(1))[0]! / 2 ** 32) * (hi - lo));
}
export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) throw new RangeError("Input buffers must have the same byte length");
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}
const desktopOnly = (name: string) => (): never => {
  throw new Error(`${name} is not available in the web app (desktop only).`);
};
export const createPublicKey = desktopOnly("crypto.createPublicKey");
export const createPrivateKey = desktopOnly("crypto.createPrivateKey");
export const generateKeyPairSync = desktopOnly("crypto.generateKeyPairSync");
export const sign = desktopOnly("crypto.sign");
export const verify = desktopOnly("crypto.verify");
export const webcrypto = globalThis.crypto;

export default { createHash, createHmac, randomUUID, randomBytes, randomInt, timingSafeEqual, createPublicKey, createPrivateKey, generateKeyPairSync, sign, verify, webcrypto };
