/**
 * Watches each live view stream and writes plain-English lines to the log,
 * so we can tell WHY live view chops instead of guessing:
 *
 *  - "can't keep up": ffmpeg is running slower than real time (speed < 1x).
 *    The Pi is too busy, so sound and picture both stutter.
 *  - "losing data": ffmpeg reports missing or broken packets from the camera.
 *    That's the network between the camera and the Pi.
 *
 * It never logs the ffmpeg command (it contains the camera password).
 */
export declare const REPORT_EVERY_MS = 15000;
export declare const SLOW_SPEED = 0.95;
export type Progress = {
    fps?: number;
    speed?: number;
    dropFrames?: number;
};
/** Reads ffmpeg's "-progress pipe:1" block (key=value lines). */
export declare function parseProgress(text: string): Progress | undefined;
export declare function isDataLossLine(line: string): boolean;
/** Running numbers for one live view session. */
export declare class LiveViewStats {
    readonly startedAt: number;
    private speeds;
    private fpsValues;
    private windowSpeeds;
    private windowLoss;
    totalLoss: number;
    slowWarnings: number;
    lossWarnings: number;
    lastDropFrames: number;
    constructor(now?: number);
    addProgress(p: Progress): void;
    addDataLoss(): void;
    /** What to warn about for the last few seconds. Clears the window. */
    takeWindow(): {
        slow?: number;
        loss?: number;
    };
    summary(now?: number): string;
}
/**
 * Wraps camera-ffmpeg's ffmpeg process so every live view is watched.
 * camera-ffmpeg looks the class up on its module each time it starts a stream,
 * so replacing it here is enough. Safe to call more than once.
 */
export declare function installLiveViewMonitor(): void;
