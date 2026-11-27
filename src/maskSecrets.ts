// Hides passwords before anything reaches the Homebridge log, so logs are safe
// to share. Covers the camera passwords from the config and any rtsp:// login.

const RTSP_LOGIN = /(rtsp:\/\/[^:\s/]*:)[^\s]*@(?=[^@\s]*(?:\s|$))/g;

export function makeMasker(secrets: Array<string | undefined>) {
  const words = secrets.filter((s): s is string => typeof s === "string" && s.length >= 3);
  // Longest first, so a password that contains another one is fully hidden.
  words.sort((a, b) => b.length - a.length);

  const maskString = (text: string): string => {
    let out = text.replace(RTSP_LOGIN, "$1***@");
    for (const word of words) out = out.split(word).join("***");
    return out;
  };

  const mask = (value: unknown): unknown => {
    if (typeof value === "string") return maskString(value);
    if (value instanceof Error) {
      const copy = new Error(maskString(value.message));
      copy.stack = value.stack ? maskString(value.stack) : undefined;
      return copy;
    }
    if (value && typeof value === "object") {
      try {
        return JSON.parse(maskString(JSON.stringify(value)));
      } catch {
        return value;
      }
    }
    return value;
  };

  return { maskString, mask };
}

type LogFn = (message: unknown, ...params: unknown[]) => void;

// Wraps a Homebridge logger so every message and parameter is masked.
export function maskLogger<T extends object>(log: T, secrets: Array<string | undefined>): T {
  const { mask } = makeMasker(secrets);
  const wrapped: Record<string, unknown> = { ...(log as Record<string, unknown>) };
  for (const level of ["info", "warn", "error", "debug", "success", "log"]) {
    const fn = (log as Record<string, unknown>)[level];
    if (typeof fn !== "function") continue;
    wrapped[level] = (...args: unknown[]) => (fn as LogFn).apply(log, args.map(mask) as [unknown, ...unknown[]]);
  }
  return wrapped as T;
}
