"use strict";
/**
 * Builds the ffmpeg audio filter chain used for the HomeKit live stream.
 *
 * With no extra options this returns exactly the filter the plugin has always
 * used, so existing setups sound the same until a new option is turned on.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.CRACKLE_FILTERS = exports.MAX_AUDIO_VOLUME = exports.MIN_AUDIO_VOLUME = exports.BASE_AUDIO_FILTER = void 0;
exports.normaliseVolume = normaliseVolume;
exports.normaliseNoiseReduction = normaliseNoiseReduction;
exports.buildAudioFilter = buildAudioFilter;
/**
 * Gives the audio smooth, evenly spaced timestamps.
 *
 * Tapo cameras send audio with uneven timestamps. The old filter
 * (aresample=async=16000) "corrected" them by cutting out chunks and inserting
 * silence several times a second, which made the sound choppy and crackly.
 * Live view only needs the samples played back in order, so we renumber them.
 */
exports.BASE_AUDIO_FILTER = "asetpts=N/SR/TB";
exports.MIN_AUDIO_VOLUME = 10;
exports.MAX_AUDIO_VOLUME = 1000;
// Values tested against 8 kHz pcm_alaw audio, which is what Tapo cameras send.
// "light" follows the noise level as it changes; "medium" and "strong" use a
// fixed noise floor, which removes much more hiss but can thin out quiet voices.
const NOISE_FILTERS = {
    light: ["highpass=f=150", "lowpass=f=3800", "afftdn=nr=12:nf=-50:tn=1"],
    medium: ["highpass=f=200", "lowpass=f=3800", "afftdn=nr=24:nf=-40"],
    strong: ["highpass=f=200", "lowpass=f=3800", "afftdn=nr=30:nf=-35"],
};
// Evens out loud and quiet speech so a big volume boost doesn't just make
// shouting louder.
const COMPRESSOR = "acompressor=threshold=0.1:ratio=3:attack=5:release=150";
// Stops boosted audio from clipping (crackling). level=false keeps the limiter
// from adding its own gain on top of ours.
const LIMITER = "alimiter=limit=0.95:level=false";
function normaliseVolume(volumePercent) {
    const value = Number(volumePercent);
    if (!Number.isFinite(value) || value <= 0) {
        return 100;
    }
    return Math.min(exports.MAX_AUDIO_VOLUME, Math.max(exports.MIN_AUDIO_VOLUME, Math.round(value)));
}
function normaliseNoiseReduction(level) {
    return level === "light" || level === "medium" || level === "strong"
        ? level
        : "off";
}
// Repairs clipped peaks, then removes clicks and crackle from the microphone.
// Done first, before anything makes the sound louder.
exports.CRACKLE_FILTERS = ["adeclip", "adeclick"];
function buildAudioFilter(volumePercent, noiseReduction, removeCrackle) {
    const volume = normaliseVolume(volumePercent);
    const noise = normaliseNoiseReduction(noiseReduction);
    const filters = [exports.BASE_AUDIO_FILTER];
    if (removeCrackle === true) {
        filters.push(...exports.CRACKLE_FILTERS);
    }
    if (noise !== "off") {
        filters.push(...NOISE_FILTERS[noise]);
    }
    if (volume > 100) {
        filters.push(COMPRESSOR);
    }
    if (volume !== 100) {
        filters.push(`volume=${(volume / 100).toFixed(2)}`);
    }
    if (noise !== "off" || volume > 100) {
        filters.push(LIMITER);
    }
    // camera-ffmpeg splits its arguments on spaces, so the chain must not
    // contain any.
    return filters.join(",");
}
//# sourceMappingURL=audioFilters.js.map