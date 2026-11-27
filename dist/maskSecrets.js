"use strict";
// Hides passwords before anything reaches the Homebridge log, so logs are safe
// to share. Covers the camera passwords from the config and any rtsp:// login.
Object.defineProperty(exports, "__esModule", { value: true });
exports.makeMasker = makeMasker;
exports.maskLogger = maskLogger;
const RTSP_LOGIN = /(rtsp:\/\/[^:\s/]*:)[^\s]*@(?=[^@\s]*(?:\s|$))/g;
function makeMasker(secrets) {
    const words = secrets.filter((s) => typeof s === "string" && s.length >= 3);
    // Longest first, so a password that contains another one is fully hidden.
    words.sort((a, b) => b.length - a.length);
    const maskString = (text) => {
        let out = text.replace(RTSP_LOGIN, "$1***@");
        for (const word of words)
            out = out.split(word).join("***");
        return out;
    };
    const mask = (value) => {
        if (typeof value === "string")
            return maskString(value);
        if (value instanceof Error) {
            const copy = new Error(maskString(value.message));
            copy.stack = value.stack ? maskString(value.stack) : undefined;
            return copy;
        }
        if (value && typeof value === "object") {
            try {
                return JSON.parse(maskString(JSON.stringify(value)));
            }
            catch {
                return value;
            }
        }
        return value;
    };
    return { maskString, mask };
}
// Wraps a Homebridge logger so every message and parameter is masked.
function maskLogger(log, secrets) {
    const { mask } = makeMasker(secrets);
    const wrapped = { ...log };
    for (const level of ["info", "warn", "error", "debug", "success", "log"]) {
        const fn = log[level];
        if (typeof fn !== "function")
            continue;
        wrapped[level] = (...args) => fn.apply(log, args.map(mask));
    }
    return wrapped;
}
//# sourceMappingURL=maskSecrets.js.map