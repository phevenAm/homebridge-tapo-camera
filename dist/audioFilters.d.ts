/**
 * Builds the ffmpeg audio filter chain used for the HomeKit live stream.
 *
 * With no extra options this returns exactly the filter the plugin has always
 * used, so existing setups sound the same until a new option is turned on.
 */
export type NoiseReductionLevel = "off" | "light" | "medium" | "strong";
/**
 * Gives the audio smooth, evenly spaced timestamps.
 *
 * Tapo cameras send audio with uneven timestamps. The old filter
 * (aresample=async=16000) "corrected" them by cutting out chunks and inserting
 * silence several times a second, which made the sound choppy and crackly.
 * Live view only needs the samples played back in order, so we renumber them.
 */
export declare const BASE_AUDIO_FILTER = "asetpts=N/SR/TB";
export declare const MIN_AUDIO_VOLUME = 10;
export declare const MAX_AUDIO_VOLUME = 1000;
export declare function normaliseVolume(volumePercent: unknown): number;
export declare function normaliseNoiseReduction(level: unknown): NoiseReductionLevel;
export declare const CRACKLE_FILTERS: string[];
export declare function buildAudioFilter(volumePercent?: unknown, noiseReduction?: unknown, removeCrackle?: unknown): string;
