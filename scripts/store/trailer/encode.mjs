#!/usr/bin/env node
// Encodes the trailer from the frames of render.mjs and the music of
// music.mjs, to the Store's MP4 trailer format: 1920 × 1080, H.264 High,
// progressive, closed GOP of half the frame rate, 2 B-frames, 4:2:0, BT.709;
// AAC-LC 48 kHz stereo 384 kb/s at −16 LUFS (EBU R128, one fixed gain).
//
//   node scripts/store/trailer/encode.mjs <render-dir> <en|fr> <out.mp4> [thumbnail-out.png]
//
// Needs ffmpeg (on PATH, or its path in FFMPEG). Runs on Windows or Linux.
import { copyFileSync, readdirSync, statSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { FPS } from "./edit.mjs";

const [renderRoot, lang, outFile, thumbOut] = process.argv.slice(2);
if (!renderRoot || !lang || !outFile) { console.error("usage: encode.mjs <render-dir> <en|fr> <out.mp4> [thumbnail-out.png]"); process.exit(2); }
const ffmpeg = process.env.FFMPEG || "ffmpeg";
const dir = join(renderRoot, lang);
// The music, written for the trailer's exact length
const seconds = readdirSync(join(dir, "frames")).filter((f) => f.endsWith(".jpg")).length / FPS;
const music = join(dir, "music.wav");
execFileSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), "music.mjs"), music, String(seconds)], { stdio: "inherit" });
// −16 LUFS: the music's loudness measured (EBU R128), then one fixed gain
const r128 = spawnSync(ffmpeg, ["-hide_banner", "-nostats", "-i", music, "-af", "ebur128=framelog=quiet", "-f", "null", "-"], { encoding: "utf8" }).stderr;
const measured = Number(/I:\s+(-?[\d.]+) LUFS/.exec(r128)?.[1]);
if (!Number.isFinite(measured)) throw new Error("could not measure the music's loudness");
const gain = -16 - measured;
console.log(`music: ${measured} LUFS, gain ${gain.toFixed(1)} dB`);
const gop = Math.round(FPS / 2);
execFileSync(ffmpeg, [
  "-y", "-hide_banner", "-loglevel", "error",
  "-framerate", String(FPS), "-i", join(dir, "frames", "%05d.jpg"),
  "-i", music,
  "-filter_complex",
  "[0:v]scale=in_range=full:out_range=tv:in_color_matrix=bt601:out_color_matrix=bt709,format=yuv420p[v];" +
  `[1:a]volume=${gain.toFixed(2)}dB,alimiter=limit=0.84:level=false,aresample=48000[a]`, // peaks under −1.5 dBFS
  "-map", "[v]", "-map", "[a]",
  "-c:v", "libx264", "-profile:v", "high", "-preset", "slow", "-crf", "21", "-maxrate", "12M", "-bufsize", "24M",
  "-g", String(gop), "-keyint_min", String(gop), "-sc_threshold", "0", "-bf", "2", "-flags", "+cgop",
  "-x264-params", "colorprim=bt709:transfer=bt709:colormatrix=bt709:range=tv",
  "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709", "-color_range", "tv",
  "-c:a", "aac", "-b:a", "384k", "-ar", "48000", "-ac", "2",
  "-t", String(seconds), "-movflags", "+faststart",
  outFile,
], { stdio: "inherit" });
console.log(`${outFile}: ${(statSync(outFile).size / 1e6).toFixed(2)} MB`);
if (thumbOut) { copyFileSync(join(dir, "thumbnail.png"), thumbOut); console.log(thumbOut); }
