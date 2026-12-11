// node:stream for the browser: only the names, for desktop-only code paths (attachments from local files).
import { EventEmitter } from "./events";

export class Readable extends EventEmitter {
  static from(): never {
    throw new Error("Streams of local files are not available in the web app.");
  }
  static fromWeb(): never {
    throw new Error("Streams of local files are not available in the web app.");
  }
}
export class Writable extends EventEmitter {}
export class PassThrough extends EventEmitter {}
export class Transform extends EventEmitter {}
export async function pipeline(): Promise<never> {
  throw new Error("Streams of local files are not available in the web app.");
}
export default { Readable, Writable, PassThrough, Transform, pipeline };
