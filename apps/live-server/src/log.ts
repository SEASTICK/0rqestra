// Structured, one-line JSON logs. Tokens and other secrets are never passed to the logger; as a
// second line of defence, any field whose name suggests a secret, and anything that looks like a JWT,
// is replaced before it is written.

export type LogFields = Record<string, string | number | boolean | null | undefined>;
export type Logger = (level: "info" | "warn" | "error", msg: string, fields?: LogFields) => void;

const SECRET_KEY = /token|secret|password|authorization|apikey|key$/i;
const JWT_LIKE = /[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g;

export function redact(fields: LogFields = {}): LogFields {
  const out: LogFields = {};
  for (const [k, v] of Object.entries(fields)) {
    if (SECRET_KEY.test(k)) out[k] = "[redacted]";
    else if (typeof v === "string") out[k] = v.replace(JWT_LIKE, "[redacted]");
    else out[k] = v;
  }
  return out;
}

export function jsonLogger(write: (line: string) => void = (line) => process.stdout.write(`${line}\n`)): Logger {
  return (level, msg, fields) => write(JSON.stringify({ t: new Date().toISOString(), level, msg: msg.replace(JWT_LIKE, "[redacted]"), ...redact(fields) }));
}

export const silentLogger: Logger = () => undefined;
