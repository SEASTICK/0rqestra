// Node modules that only make sense on a computer (running programs, local servers, compression of local
// files). The web app keeps the import working and answers every call with a clear error. Features that
// need them are shown as "desktop only" in the interface.
const fail = (name: string) => (): never => {
  throw new Error(`${name} is not available in the web app. Use the Orqestra desktop app for this.`);
};

export class ChildProcess {}
export const spawn = fail("Running programs");
export const spawnSync = fail("Running programs");
export const execFile = fail("Running programs");
export const execFileSync = fail("Running programs");
export const exec = fail("Running programs");
export const execSync = fail("Running programs");
export const fork = fail("Running programs");
export const createServer = fail("Local servers");
export const request = fail("Local network requests");
export const get = fail("Local network requests");
export const connect = fail("Local network connections");
export const createConnection = fail("Local network connections");
export class Server {}
export class Socket {}
export const gzipSync = fail("Compression");
export const gunzipSync = fail("Compression");
export const deflateSync = fail("Compression");
export const inflateSync = fail("Compression");
export const deflateRawSync = fail("Compression");
export const inflateRawSync = fail("Compression");
export const brotliCompressSync = fail("Compression");
export const brotliDecompressSync = fail("Compression");
export const createGzip = fail("Compression");
export const createGunzip = fail("Compression");
export const createInterface = fail("Reading from a terminal");
export class Script {
  constructor() {
    fail("Running scripts")();
  }
}
export const runInNewContext = fail("Running scripts");
export const constants = {};
export default {
  ChildProcess, spawn, spawnSync, execFile, execFileSync, exec, execSync, fork, createServer, request, get, connect, createConnection,
  Server, Socket, gzipSync, gunzipSync, deflateSync, inflateSync, deflateRawSync, inflateRawSync, brotliCompressSync, brotliDecompressSync,
  createGzip, createGunzip, createInterface, Script, runInNewContext, constants,
};
