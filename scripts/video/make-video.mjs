#!/usr/bin/env node
// make-video.mjs (card F-11): record the web app, voice it, assemble the Float402 demo video. One command:
//   node scripts/video/make-video.mjs --base-url <url> [--mock] [--out <path>]
// Other flags: --txs <driver-log.json> (Fuji tx hashes for explorer shots), --live-demo <url> (end card), --plan (print the
//   resolved plan and exit), --keep (keep work files), --video-md <path>.
// Voice (owner decision 5 Dec): default = SILENT recording + scripts/video/teleprompter.md (regenerated every run). With
//   --voice <audio file> (one full take, any format) the voice is trimmed + loudnorm'd and the scenes are fitted to it; scene starts
//   are detected from pauses or given as --marks 0,25,70,120 (seconds in the trimmed voice). The voice is never sped up.
//   --tts [--tts-voice <name>] [--sapi] builds a synthetic voice for REHEARSAL only.
// --mock is a rehearsal against ?mock=1 data: every frame is stamped "REHEARSAL - MOCK DATA" and the default output is
//   out/float402-rehearsal-mock.mp4, so it can never be taken for the final file.
// Steps: narration -> TTS (edge-tts) -> measure -> record (Playwright, system Chrome) -> ffmpeg assembly -> duration gate (<=150 s).
// Tools live OUTSIDE the repo: %LOCALAPPDATA%/float402-video-tools (override: F402_VIDEO_TOOLS) holds playwright-core and a uv venv
// with edge-tts. See plan/raporlar/F-11.md for the one-time setup. Needs ffmpeg/ffprobe on PATH and Chrome or Edge.
// Mac (card F-35): F402_VIDEO_TOOLS=<dir>; F402_PLAYWRIGHT=<dir with node_modules/playwright-core> overrides where playwright-core
//   comes from; <tools>/ms-playwright (if present) becomes PLAYWRIGHT_BROWSERS_PATH; with no Chrome/Edge the script falls back to
//   Playwright's own chromium (F402_BROWSER_CHANNEL=chromium skips the Chrome/Edge tries). The system TTS fallback is `say` on Mac.
//   When ffmpeg has no drawtext/subtitles filters (Homebrew's slim build), the cards and subtitles are rendered by the browser as
//   PNGs and overlaid (F402_TEXT_RENDER=browser|ffmpeg forces one way).
// Texts (F-35): the narrator READS hazirlik/VIDEO-OKUMA.md (Turkish; plain lines under '## Sahne N'; --read-md <path>) -> teleprompter,
//   TTS rehearsal, pause matching. SUBTITLES are the English '> ' lines of hazirlik/FLOAT402-VIDEO.md, shown in written form (402,
//   Float402, ERC-8004). Fallback copies of both live in scenes.json.
/* global process, console, setTimeout */
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../..");
const argv = process.argv.slice(2);
const flag = (n) => argv.includes(n);
const opt = (n, d) => {
  const i = argv.indexOf(n);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : d;
};
const fail = (m) => {
  console.error(`\nFAIL: ${m}`);
  process.exit(1);
};
const log = (m) => console.log(`[video] ${m}`);

const manifest0 = JSON.parse(readFileSync(join(here, "scenes.json"), "utf8"));
const baseUrl = (opt("--base-url", "") ?? "").replace(/\/$/, "");
const mock = flag("--mock");
const planOnly = flag("--plan");
const subsOn = flag("--subs") || manifest0.subtitles !== false; // scenes.json "subtitles": false = no subtitle overlay (--subs forces it on)
if (!/^https?:\/\//.test(baseUrl)) fail("usage: node scripts/video/make-video.mjs --base-url <url> [--mock] [--out <path>]");
const outDir = join(repo, "out");
const outPath = resolve(opt("--out", join(outDir, mock ? "float402-rehearsal-mock.mp4" : argv.includes("--voice") ? "float402-demo.mp4" : flag("--tts") ? "float402-rehearsal-tts.mp4" : "float402-demo-silent.mp4")));
const work = join(outDir, "video-work");
const liveDemo = opt("--live-demo", baseUrl.includes("localhost") ? "(set --live-demo <url>)" : baseUrl);
const videoMd = resolve(opt("--video-md", join(repo, "../hazirlik/FLOAT402-VIDEO.md")));
const readMd = resolve(opt("--read-md", join(repo, "../hazirlik/VIDEO-OKUMA.md")));
const manifest = JSON.parse(readFileSync(join(here, "scenes.json"), "utf8"));
const FPS = 30;
const W = 1280;
const H = 720;

// ---------- tools ----------
const toolsDir = process.env.F402_VIDEO_TOOLS ?? join(process.env.LOCALAPPDATA ?? join(homedir(), ".cache"), "float402-video-tools");
const venvBin = join(toolsDir, ".venv", process.platform === "win32" ? "Scripts" : "bin");
const edgeTts = join(venvBin, process.platform === "win32" ? "edge-tts.exe" : "edge-tts");
const pwDir = process.env.F402_PLAYWRIGHT ?? toolsDir;
if (!process.env.PLAYWRIGHT_BROWSERS_PATH && existsSync(join(toolsDir, "ms-playwright"))) process.env.PLAYWRIGHT_BROWSERS_PATH = join(toolsDir, "ms-playwright");
function run(cmd, args, o = {}) {
  const r = spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 1 << 28, ...o });
  if (r.error) fail(`${cmd}: ${r.error.message}`);
  return r;
}
function ff(args, cwd) {
  const r = run("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", ...args], { cwd });
  if (r.status !== 0) fail(`ffmpeg ${args.slice(0, 6).join(" ")} ...\n${r.stderr}`);
}
function duration(file) {
  const r = run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file]);
  const d = parseFloat(r.stdout);
  if (!(d > 0)) fail(`ffprobe could not read ${file}`);
  return d;
}

// ---------- narration: video file first, manifest fallback ----------
function extractNarrations(md) {
  // Scene blocks start at a heading/list item that names scene N (EN "Scene", TR "Sahne") or a bare "N." list item. Narration is
  // every '> ' blockquote line in the block, or the text after a 'Narration:' / 'VO:' / 'Voice-over:' / 'Anlatim:' label.
  const lines = md.split(String.fromCharCode(10)).map((l) => l.replace(/\r$/, ""));
  const found = {};
  let cur = 0;
  for (const raw of lines) {
    const head = raw.match(/^\s*(?:#{1,6}\s*|[-*]\s*)?(?:\*\*)?\s*(?:(?:scene|sahne)\s*(\d)|(\d)\.\s)/i);
    if (head) {
      cur = Number(head[1] ?? head[2]);
      continue;
    }
    if (!cur) continue;
    const q = raw.match(/^\s*>\s?(.*)$/);
    const lab = raw.match(/^\s*(?:[-*]\s*)?(?:\*\*)?(?:narration|vo|voice-over|voiceover|anlat[ıi]m)(?:\*\*)?\s*:\s*(.+)$/i);
    const text = q ? q[1] : lab ? lab[1] : null;
    if (text && text.trim()) found[cur] = `${found[cur] ?? ""} ${text.replace(/[*_`]/g, "").trim()}`.trim();
  }
  return found;
}
// Reading script (VIDEO-OKUMA.md): every plain text line under a '## Sahne N' / '## Scene N' heading; skips '*(...)*' stage notes.
function extractReading(md) {
  const found = {};
  let cur = 0;
  for (const raw of md.split(String.fromCharCode(10)).map((l) => l.replace(/\r$/, ""))) {
    const head = raw.match(/^\s*#{1,6}\s*(?:scene|sahne)\s*(\d)/i);
    if (head) { cur = Number(head[1]); continue; }
    if (/^\s*#/.test(raw)) { cur = 0; continue; }
    const line = raw.trim();
    if (!cur || !line || /^\*?\(.*\)\*?$/.test(line) || /^[|>-]/.test(line)) continue;
    found[cur] = `${found[cur] ?? ""} ${line.replace(/[*_`]/g, "")}`.trim();
  }
  return found;
}
// subtitles show the written form, the script spells out how to say it
const written = (s) => s.replace(/Float four-oh-two/gi, "Float402").replace(/four-oh-two/gi, "402").replace(/E-R-C eighty-oh-four/gi, "ERC-8004").replace(/E-R-C/g, "ERC");
let fromMd = {};
if (!subsOn) log("subtitles off (scenes.json subtitles:false; --subs forces them on)");
else if (existsSync(videoMd)) fromMd = extractNarrations(readFileSync(videoMd, "utf8"));
else log(`note: ${videoMd} not found, using manifest narration`);
let fromRead = {};
if (existsSync(readMd)) fromRead = extractReading(readFileSync(readMd, "utf8"));
else log(`note: ${readMd} not found, using manifest reading text`);
const scenes = manifest.scenes.map((s, i) => {
  const md = fromMd[i + 1];
  const rd = fromRead[i + 1] ?? s.reading ?? null;
  const narration = (md ?? s.narration ?? s.reading ?? "").replace(/\s+/g, " ").trim();
  return {
    ...s,
    narration,
    subtitle: written(narration),
    reading: (rd ?? narration).replace(/\s+/g, " ").trim(),
    narrationSource: md ? "FLOAT402-VIDEO.md" : "scenes.json (fallback)",
    readingSource: fromRead[i + 1] ? "VIDEO-OKUMA.md" : s.reading ? "scenes.json (fallback)" : "subtitle text",
  };
});
for (const s of scenes) log(`${s.id}: read text from ${s.readingSource} (${s.reading.split(" ").length} words)${subsOn ? `, subtitles from ${s.narrationSource} (${s.narration.split(" ").length} words)` : ", subtitles off"}`);

// ---------- explorer resolution ----------
function loadJson(p) {
  try {
    return JSON.parse(readFileSync(p, "utf8"));
  } catch {
    return null;
  }
}
const depDir = join(repo, "contracts", "deployments");
const depFiles = existsSync(depDir) ? readdirSync(depDir).filter((f) => /^43113-float402.*\.json$/.test(f)).sort() : [];
const dep = depFiles.length ? loadJson(join(depDir, depFiles.includes("43113-float402.json") ? "43113-float402.json" : depFiles[depFiles.length - 1])) : null;
let txs = [];
{
  const cands = [opt("--txs", null), ...(existsSync(join(repo, "plan/raporlar")) ? readdirSync(join(repo, "plan/raporlar")).filter((f) => /fuji.*txs.*\.json$/i.test(f)).map((f) => join(repo, "plan/raporlar", f)) : [])].filter(Boolean);
  for (const c of cands) {
    const j = loadJson(resolve(c));
    if (j && Number(j.chainId) === 43113 && Array.isArray(j.steps)) {
      txs = j.steps;
      log(`explorer: ${txs.length} Fuji txs from ${c}`);
      break;
    }
  }
}
function contractAddress(name) {
  const v = dep?.[name] ?? dep?.contracts?.[name];
  return typeof v === "string" ? v : v?.address ?? null;
}
function resolveExplorer(e) {
  if (e.kind === "tx") {
    const hit = txs.find((t) => t.step === e.step && (!e.whatIncludes || String(t.what).includes(e.whatIncludes)) && (!e.hashPrefix || String(t.txHash).startsWith(e.hashPrefix)));
    return hit?.txHash ? `${manifest.explorerBase}/tx/${hit.txHash}` : null;
  }
  const a = contractAddress(e.contract);
  return a ? `${manifest.explorerBase}/address/${a}` : null;
}
async function urlOk(u) {
  try {
    const r = await fetch(u, { method: "GET", signal: AbortSignal.timeout(15000), headers: { "user-agent": "Mozilla/5.0" } });
    return r.status < 400;
  } catch {
    return false;
  }
}
for (const s of scenes) {
  const kept = [];
  for (const shot of s.shots) {
    if (shot.explorer) {
      const u = resolveExplorer(shot.explorer);
      if (!u) {
        log(`${s.id}: explorer shot "${shot.explorer.label}" skipped (no Fuji data yet)`);
        continue;
      }
      if (!planOnly && !(await urlOk(u))) {
        log(`${s.id}: explorer shot "${shot.explorer.label}" skipped (${u} not reachable)`);
        continue;
      }
      kept.push({ ...shot, url: u });
    } else {
      const [path, hash] = shot.route.split("#");
      kept.push({ ...shot, url: baseUrl + path + (mock ? (path.includes("?") ? "&mock=1" : "?mock=1") : "") + (hash ? `#${hash}` : "") });
    }
  }
  s.shots = kept;
}
if (planOnly) {
  for (const s of scenes) console.log(s.id, s.targetSec + "s", s.shots.map((x) => `${x.url} (w${x.weight})`).join("  ->  "));
  process.exit(0);
}

const words = (s) => s.reading.split(" ").length; // what is SAID drives timing
const WPS = manifest.readWordsPerSec ?? 2.6; // calm read speed of the reading text (Turkish TTS measured 1.6 words/s, 5 Dec)
function chunks(text) {
  const out = [];
  for (const sent of text.match(/[^.!?]+[.!?]?/g)?.map((x) => x.trim()).filter(Boolean) ?? []) {
    if (sent.length <= 88) out.push(sent);
    else {
      let cur = "";
      for (const part of sent.split(/(?<=,)\s+/)) {
        if (cur && (cur + " " + part).length > 88) { out.push(cur); cur = part; } else cur = cur ? `${cur} ${part}` : part;
      }
      if (cur) out.push(cur);
    }
  }
  return out;
}
// ---------- teleprompter (always regenerated: it follows FLOAT402-VIDEO.md) ----------
{
  const totalWords = scenes.reduce((a, x) => a + words(x), 0);
  const md = [
    "# Float402 demo video: teleprompter (okuma metni)",
    "",
    "Generated by `scripts/video/make-video.mjs` from `hazirlik/VIDEO-OKUMA.md` (what you read, Turkish)"+(subsOn?" and `hazirlik/FLOAT402-VIDEO.md` (English subtitles)":"; no subtitles")+". Fallback: `scenes.json`. Do not edit by hand.",
    "",
    `Nasıl kaydedilir: iPhone **Ses Kayıtları** (Voice Memos), sessiz oda, telefon ağızdan ~20 cm. Aşağıdaki satırları sakin ve net, **tek seferde** oku; sahneler arasında **2 saniye sus** (sahne geçişi bu sessizlikten bulunur). Toplam ${totalWords} kelime, sakin hızda yaklaşık ${Math.round(totalWords / WPS)} sn + ${scenes.length - 1} × 2 sn ara. Hata yaparsan durma, cümleyi baştan tekrar oku ve devam et (ya da baştan al). Dosyayı (m4a) AirDrop ile Mac'e gönder; sonra: \`node scripts/video/make-video.mjs --base-url <url> --voice <dosya.m4a>\`.`,
    "Okunuşlar: \"Float dört yüz iki\", \"E-R-C sekiz bin dört\", \"passkey\" = \"paskiy\".",
    "",
  ];
  let at = manifest.cards.title.seconds;
  for (const [i, sc] of scenes.entries()) {
    const est = words(sc) / WPS;
    md.push(`## Sahne ${i + 1}: ${sc.title}`, "", `- Videoda yaklaşık ${Math.floor(at / 60)}:${String(Math.round(at % 60)).padStart(2, "0")}'da başlar; ${words(sc)} kelime, sakin hızda ~${est.toFixed(0)} sn.`, `- Ekranda: ${sc.onScreen ?? sc.shots.map((x) => x.route ?? x.explorer?.label).join(" -> ")}`, "", "Sesli oku:", "");
    for (const line of sc.reading.match(/[^.!?;]+[.!?;]?["”]?/g)?.map((x) => x.trim()).filter(Boolean) ?? [sc.reading]) md.push(`> ${line}`);
    md.push("", i < scenes.length - 1 ? "*(2 saniye sus)*" : "*(son: 1 saniye bekle, kaydı durdur)*", "");
    at += Math.max(sc.targetSec, est + 2);
  }
  md.push("Toplam sınır 2:30 (başlık ve kapanış kartları 5 sn dahil). Aşılırsa betik video üretmek yerine hata verip durur.", "");
  writeFileSync(join(here, "teleprompter.md"), md.join("\n"), "utf8");
}
// ---------- voice timeline ----------
// Main path: silent screen recording + teleprompter (the owner reads the script). --voice <file> fits scenes to his ONE narration
// track; --tts builds a synthetic track for rehearsal. The voice is never sped up: video scenes stretch or shrink to it.
mkdirSync(work, { recursive: true });
for (const f of readdirSync(work)) rmSync(join(work, f), { recursive: true, force: true });
const LEAD = 0.4; // voice starts this late after the title card
const TAIL = 0.8; // breathing room after the last word
const voiceIn = opt("--voice", null);
const useTts = flag("--tts");
if (voiceIn && useTts) fail("use either --voice <file> or --tts, not both");
const mode = voiceIn ? "voice" : useTts ? "tts" : "silent";
let voicePath = null;
let voiceDur = 0;
let marks = [];
function tts(text, file) {
  const txt = join(work, "_tts.txt");
  writeFileSync(txt, text, "utf8");
  if (!flag("--sapi") && existsSync(edgeTts)) {
    const r = run(edgeTts, ["--file", txt, "--voice", opt("--tts-voice", manifest.voice), `--rate=${manifest.voiceRate}`, "--write-media", file]);
    if (r.status === 0 && existsSync(file)) return;
    log(`edge-tts failed (${(r.stderr || "").trim().split(String.fromCharCode(10)).pop()}), falling back to the system voice`);
  }
  if (process.platform === "darwin") {
    const aiff = file.replace(/\.mp3$/, ".aiff");
    const r = run("say", [...(manifest.sayVoice ? ["-v", manifest.sayVoice] : []), "-o", aiff, "-f", txt]);
    if (r.status !== 0) fail(`no TTS available: ${r.stderr}`);
    ff(["-i", aiff, file]);
    return;
  }
  const wav = file.replace(/\.mp3$/, ".wav");
  const ps = `Add-Type -AssemblyName System.Speech; $s=New-Object System.Speech.Synthesis.SpeechSynthesizer; $s.SetOutputToWaveFile('${wav}'); $s.Speak([IO.File]::ReadAllText('${txt}')); $s.Dispose()`;
  const r = run("powershell", ["-NoProfile", "-Command", ps]);
  if (r.status !== 0) fail(`no TTS available: ${r.stderr}`);
  ff(["-i", wav, file]);
}
if (mode === "voice") {
  if (!existsSync(voiceIn)) fail(`voice file not found: ${voiceIn}`);
  voicePath = join(work, "voice.wav");
  // trim leading/trailing silence (areverse trick), then loudness-normalize; any input rate/format is resampled to 48 kHz mono
  const trim = "silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.05";
  // m4a (iPhone Voice Memos: AAC or ALAC), mp3, wav, ... all go through ffmpeg; -vn drops a cover image some apps embed
  ff(["-i", resolve(voiceIn), "-vn", "-af", `highpass=f=70,${trim},areverse,${trim},areverse,loudnorm=I=-16:TP=-1.5:LRA=11`, "-ar", "48000", "-ac", "1", voicePath], work);
  voiceDur = duration(voicePath);
  const m = opt("--marks", null);
  if (m) {
    marks = m.split(",").map(Number);
    if (marks.length !== scenes.length || marks.some((x) => !Number.isFinite(x)) || marks[0] !== 0 || marks.some((x, i) => i && x <= marks[i - 1] + 2)) fail(`--marks needs ${scenes.length} increasing seconds starting at 0 (times in the trimmed voice, see work/voice.wav); got "${m}"`);
    if (marks[marks.length - 1] >= voiceDur) fail(`last mark ${marks[marks.length - 1]} is beyond the voice (${voiceDur.toFixed(1)} s)`);
  } else {
    // find pauses; pick, per scene boundary, the pause closest to where the word count says the next scene starts
    const r = run("ffmpeg", ["-hide_banner", "-i", voicePath, "-af", "silencedetect=noise=-38dB:d=0.55", "-f", "null", "-"]);
    const sil = [];
    let st = null;
    for (const ln of r.stderr.split(String.fromCharCode(10))) {
      const a = ln.match(/silence_start: ([\d.]+)/);
      const e = ln.match(/silence_end: ([\d.]+)/);
      if (a) st = Number(a[1]);
      if (e && st !== null) { sil.push({ s: st, e: Number(e[1]) }); st = null; }
    }
    const totalW = scenes.reduce((a, x) => a + words(x), 0);
    const wants = [];
    for (let i = 0, cw = 0; i < scenes.length - 1; i++) wants.push(((cw += words(scenes[i])) / totalW) * voiceDur);
    // the reader is asked for a 2 s pause between scenes: if the N-1 LONGEST pauses each sit near where the word count puts a scene
    // start, they are the scene starts (sentence pauses are shorter)
    const longest = [...sil].sort((x, y) => y.e - y.s - (x.e - x.s)).slice(0, scenes.length - 1).sort((x, y) => x.s - y.s);
    const fits = longest.length === scenes.length - 1 && longest.every((x, k) => Math.abs((x.s + x.e) / 2 - wants[k]) < voiceDur * 0.15);
    marks = [0];
    if (fits) {
      for (const x of longest) marks.push(Number(Math.max(x.s + 0.3, x.e - 0.25).toFixed(2)));
      log(`scene starts: the ${longest.length} longest pauses (${longest.map((x) => (x.e - x.s).toFixed(1) + " s").join(", ")})`);
    }
    for (let i = 0; !fits && i < scenes.length - 1; i++) {
      const want = wants[i];
      const score = (x) => Math.abs((x.s + x.e) / 2 - want) - 3 * Math.min(x.e - x.s, 3); // nearer and longer wins
      const best = sil.filter((x) => x.s > marks[marks.length - 1] + 4).sort((x, y) => score(x) - score(y))[0];
      if (!best || Math.abs((best.s + best.e) / 2 - want) > voiceDur * 0.2) {
        log(`WARNING: no clear pause near ${want.toFixed(1)} s for scene ${i + 2}; using the word-count estimate. Pass --marks to fix.`);
        marks.push(Number(want.toFixed(2)));
      } else marks.push(Number(Math.max(best.s + 0.3, best.e - 0.25).toFixed(2)));
    }
  }
  log(`voice: ${voiceDur.toFixed(1)} s after trim + loudnorm; scene marks ${marks.join(",")} (re-run with --marks <list> to override)`);
} else if (mode === "tts") {
  const GAP = 1.0;
  const list = [];
  let cum = 0;
  for (const [i, s] of scenes.entries()) {
    const mp3 = join(work, `a${i + 1}.mp3`);
    tts(s.reading, mp3);
    const wav = join(work, `a${i + 1}.wav`);
    ff(["-i", mp3, "-af", `apad=pad_dur=${i < scenes.length - 1 ? GAP : 0}`, "-ar", "48000", "-ac", "1", wav], work);
    marks.push(i ? Number((cum - GAP / 2).toFixed(2)) : 0);
    cum += duration(wav);
    list.push(`file 'a${i + 1}.wav'`);
  }
  writeFileSync(join(work, "alist.txt"), list.join("\n"), "utf8");
  voicePath = join(work, "voice.wav");
  ff(["-f", "concat", "-safe", "0", "-i", "alist.txt", "-c", "copy", voicePath], work);
  voiceDur = duration(voicePath);
  log(`TTS rehearsal voice: ${voiceDur.toFixed(1)} s, marks ${marks.join(",")}`);
}
for (const [i, s] of scenes.entries()) {
  if (mode === "silent") {
    const est = words(s) / WPS; // rough read time, only used to avoid a scene shorter than its own script
    s.dur = Math.max(s.targetSec, Math.ceil((est + LEAD + TAIL) * 10) / 10);
    s.speech = est;
    s.voiceStart = 0;
    s.voiceEnd = s.dur;
  } else {
    const startAt = marks[i];
    const endAt = i < scenes.length - 1 ? marks[i + 1] : voiceDur + TAIL;
    s.dur = Math.max(3, Number((endAt - startAt + (i === 0 ? LEAD : 0)).toFixed(2)));
    s.speech = Math.min(endAt, voiceDur) - startAt - (i < scenes.length - 1 ? 0.3 : 0);
    s.voiceStart = i === 0 ? LEAD : 0; // subtitle window inside the scene
    s.voiceEnd = i === scenes.length - 1 ? s.dur - TAIL : s.dur;
  }
  s.extended = s.dur > s.targetSec + 0.05;
  log(`${s.id}: ${mode === "silent" ? "est. read" : "voice"} ${s.speech.toFixed(1)} s, target ${s.targetSec} s -> scene ${s.dur.toFixed(1)} s${s.extended ? " (longer than target)" : ""}`);
}
const cardSec = manifest.cards.title.seconds + manifest.cards.end.seconds;
const projected = cardSec + scenes.reduce((a, s) => a + s.dur, 0);
log(`mode ${mode}; projected total ${projected.toFixed(1)} s (limit ${manifest.maxTotalSec})`);
if (projected > manifest.maxTotalSec) fail(`projected ${projected.toFixed(1)} s exceeds ${manifest.maxTotalSec} s: shorten the script (FLOAT402-VIDEO.md / scenes.json) or the recording`);

// ---------- record ----------
let chromium;
try {
  chromium = createRequire(join(pwDir, "x.js"))("playwright-core").chromium;
} catch {
  fail(`playwright-core not found in ${pwDir} (npm i playwright-core there, or set F402_PLAYWRIGHT; see plan/raporlar/F-11.md / F-35.md)`);
}
const HIDE_DEV_UI = "nextjs-portal,[data-nextjs-toast],[data-next-badge-root]{display:none!important}";
const HL = "outline:3px solid #ff7a1a!important;outline-offset:6px!important;border-radius:14px;transition:outline-color .3s";
async function act(page, a) {
  if (a.do === "highlight") {
    const ok = await page.evaluate(({ sel, css }) => {
      document.querySelectorAll("[data-f402-hl]").forEach((e) => { e.style.cssText = e.getAttribute("data-f402-hl"); e.removeAttribute("data-f402-hl"); });
      const el = document.querySelector(sel);
      if (!el) return false;
      el.scrollIntoView({ block: "nearest", behavior: "smooth" });
      el.setAttribute("data-f402-hl", el.style.cssText);
      el.style.cssText += `;${css}`;
      return true;
    }, { sel: a.selector ?? `[data-beat-key="${a.key}"]`, css: HL });
    if (!ok) throw new Error(`highlight target ${a.selector ?? a.key} not on the page`);
  } else if (a.do === "scroll" && a.to) {
    const ok = await page.evaluate(({ to, offset }) => {
      const el = document.querySelector(to);
      if (!el) return false;
      window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY + offset, behavior: "smooth" });
      return true;
    }, { to: a.to, offset: a.offset ?? 0 });
    if (!ok) throw new Error(`scroll target ${a.to} not on the page`);
  } else if (a.do === "scroll") await page.evaluate((y) => window.scrollTo({ top: y, behavior: "smooth" }), a.y);
  else if (a.do === "click") await page.click(a.selector, { timeout: 3000 });
}
// system Chrome, then Edge, then Playwright's own chromium (Mac without Chrome/Edge); F402_BROWSER_CHANNEL=chromium (or empty) skips to it
const channel = process.env.F402_BROWSER_CHANNEL ?? "chrome";
const ownChromium = () => chromium.launch({ headless: true }).catch((e) => fail(`no browser: Chrome, Edge and Playwright's chromium all failed (${e.message.split("\n")[0]}); run \`npx playwright-core install chromium-headless-shell\` in ${pwDir}`));
const browser = !channel || channel === "chromium"
  ? await ownChromium()
  : await chromium.launch({ channel, headless: true }).catch(() => chromium.launch({ channel: "msedge", headless: true })).catch(ownChromium);
log(`browser: ${browser.browserType().name()} ${browser.version()}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function settle(page) {
  await page.addStyleTag({ content: HIDE_DEV_UI }).catch(() => {});
  await sleep(900);
}
// warm-up: the dev server compiles a route on first hit; keep that out of the recording
{
  const ctx = await browser.newContext({ viewport: { width: W, height: H } });
  const p = await ctx.newPage();
  for (const s of scenes) for (const sh of s.shots) await p.goto(sh.url, { waitUntil: "load", timeout: 90000 }).catch(() => {});
  await ctx.close();
}
for (const [i, s] of scenes.entries()) {
  const dir = join(work, `rec${i + 1}`);
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, recordVideo: { dir, size: { width: W, height: H } } });
  const page = await ctx.newPage();
  const t0 = Date.now();
  const total = s.shots.reduce((a, x) => a + x.weight, 0);
  let offset = 0;
  let start = 0;
  let acc = 0;
  for (const [k, shot] of s.shots.entries()) {
    const len = (s.dur * shot.weight) / total;
    await page.goto(shot.url, { waitUntil: "load", timeout: 60000 }).catch((e) => log(`${s.id}: goto ${shot.url} failed: ${e.message}`));
    await settle(page);
    if (k === 0) {
      offset = (Date.now() - t0) / 1000 - 0.4; // frames before this are the blank page; keep a hair of margin
      start = Date.now();
    }
    const shotStart = start + acc * 1000;
    for (const a of [...(shot.actions ?? [])].sort((x, y) => x.at - y.at)) {
      const wait = shotStart + a.at * len * 1000 - Date.now();
      if (wait > 0) await sleep(wait);
      await act(page, a).catch((e) => log(`${s.id}: action ${a.do} failed: ${e.message.split("\n")[0]}`));
    }
    acc += len;
    const rest = start + acc * 1000 - Date.now();
    if (rest > 0) await sleep(rest);
  }
  s.offset = Math.max(0, offset);
  await ctx.close();
  const webm = readdirSync(dir).find((f) => f.endsWith(".webm"));
  if (!webm) fail(`no video recorded for ${s.id}`);
  s.raw = join(dir, webm);
  log(`${s.id}: recorded (${duration(s.raw).toFixed(1)} s raw, offset ${s.offset.toFixed(1)} s)`);
}
// (the browser stays open: it may render the cards and subtitles below; closed at the end)

// ---------- subtitles ----------
const t = (x) => {
  const ms = Math.round(x * 1000);
  const p = (n, w = 2) => String(n).padStart(w, "0");
  return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
};
// English subtitle chunks spread over the scene's voice window by length (the voice may be Turkish: no word-level alignment)
const subCues = (s) => {
  const cs = chunks(s.subtitle);
  const chars = cs.reduce((a, c) => a + c.length, 0);
  let at = s.voiceStart;
  const span = s.voiceEnd - s.voiceStart - 0.2;
  return cs.map((c) => {
    const d = (span * c.length) / chars;
    const cue = { a: at, b: at + d, text: c };
    at += d;
    return cue;
  });
};
const srtLines = (s, off) => subCues(s).map((c, n) => `${n + 1}\n${t(c.a + off)} --> ${t(c.b + off)}\n${c.text}\n`);

// ---------- assemble ----------
const font = process.platform === "win32" ? "C\\:/Windows/Fonts/arialbd.ttf" : process.platform === "darwin" ? "/System/Library/Fonts/Supplemental/Arial Bold.ttf" : "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf";
const ffFilters = run("ffmpeg", ["-hide_banner", "-filters"]).stdout ?? "";
const ffText = ["drawtext", "subtitles"].every((n) => new RegExp(`\\s${n}\\s`).test(ffFilters));
const textMode = process.env.F402_TEXT_RENDER ?? (ffText ? "ffmpeg" : "browser");
log(`text rendering: ${textMode}${ffText ? "" : " (this ffmpeg has no drawtext/subtitles filters)"}`);
const STAMP = "REHEARSAL - MOCK DATA";
writeFileSync(join(work, "stamp.txt"), STAMP, "utf8");
const stampFilter = mock && textMode === "ffmpeg" ? `,drawbox=x=0:y=0:w=iw:h=44:color=0xd00000@0.92:t=fill,drawtext=fontfile='${font}':textfile=stamp.txt:fontcolor=white:fontsize=30:x=(w-text_w)/2:y=7,drawbox=x=0:y=ih-44:w=iw:h=44:color=0xd00000@0.92:t=fill,drawtext=fontfile='${font}':textfile=stamp.txt:fontcolor=white:fontsize=30:x=(w-text_w)/2:y=h-37` : "";
const ENC = ["-c:v", "libx264", "-preset", "medium", "-crf", "20", "-pix_fmt", "yuv420p", "-r", String(FPS), "-an"];
const style = "FontName=Arial,FontSize=9,Bold=1,PrimaryColour=&HFFFFFF&,OutlineColour=&H1A1A1A&,BackColour=&H80000000&,BorderStyle=4,Outline=1,Shadow=0,MarginV=" + (mock ? 22 : 10) + ",Alignment=2";
const parts = [];
const globalSrt = [];
let clock = 0;

// browser text renderer: 1280x720 PNG frames (opaque cards, transparent subtitle/stamp layers) for ffmpeg's overlay filter
let pngPage = null;
const esc = (x) => String(x).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const band = (pos) => `<div style="position:absolute;left:0;right:0;${pos}:0;height:44px;background:rgba(208,0,0,.92);color:#fff;font-size:30px;line-height:44px;text-align:center">${STAMP}</div>`;
async function png(file, html, transparent) {
  if (!pngPage) pngPage = await (await browser.newContext({ viewport: { width: W, height: H } })).newPage();
  await pngPage.setContent(`<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;width:${W}px;height:${H}px;overflow:hidden;background:${transparent ? "transparent" : "#0b2d3f"};font-family:Arial,Helvetica,sans-serif;font-weight:700}</style></head><body>${html}</body></html>`);
  await pngPage.screenshot({ path: join(work, file), omitBackground: transparent });
  return file;
}

async function card(name, sec, lines) {
  if (textMode === "browser") {
    const html = lines.map((l) => `<div style="position:absolute;left:0;right:0;top:${l.y}px;text-align:center;font-size:${l.size}px;line-height:1;color:${/^0x/.test(l.color) ? `#${l.color.slice(2)}` : l.color}">${esc(l.text)}</div>`).join("") + (mock ? band("top") + band("bottom") : "");
    await png(`${name}.png`, html, false);
    ff(["-loop", "1", "-framerate", String(FPS), "-i", `${name}.png`, "-t", String(sec), ...ENC, join(work, `${name}.mp4`)], work);
    return join(work, `${name}.mp4`);
  }
  lines.forEach((l, n) => writeFileSync(join(work, `${name}-${n}.txt`), l.text, "utf8"));
  const dt = lines.map((l, n) => `drawtext=fontfile='${font}':textfile=${name}-${n}.txt:fontcolor=${l.color}:fontsize=${l.size}:x=(w-text_w)/2:y=${l.y}`).join(",");
  ff(["-f", "lavfi", "-i", `color=c=0x0b2d3f:s=${W}x${H}:r=${FPS}:d=${sec}`, "-vf", `${dt}${stampFilter}`, "-t", String(sec), ...ENC, join(work, `${name}.mp4`)], work);
  return join(work, `${name}.mp4`);
}
const lime = "0xc5f04d";
const tc = manifest.cards.title;
parts.push(await card("card-title", tc.seconds, [
  { text: tc.headline, color: lime, size: 96, y: 230 },
  { text: tc.sub, color: "white", size: 34, y: 360 },
  { text: tc.line, color: "0xb9c7d0", size: 24, y: 440 },
]));
clock += tc.seconds;

for (const [i, s] of scenes.entries()) {
  const n = i + 1;
  const subs = subsOn && mode !== "silent";
  if (subs) {
    writeFileSync(join(work, `subs${n}.srt`), srtLines(s, 0).join("\n"), "utf8");
    globalSrt.push(...srtLines(s, clock));
  }
  const base = `fps=${FPS},scale=${W}:${H}:flags=lanczos,tpad=stop_mode=clone:stop_duration=6,trim=duration=${s.dur},setpts=PTS-STARTPTS`;
  const rel = (p) => p.replace(work + "\\", "").replace(work + "/", "");
  if (textMode === "browser") {
    const layers = [];
    if (subs) {
      for (const [k, c] of subCues(s).entries()) {
        const f = await png(`sub${n}-${k}.png`, `<div style="position:absolute;left:0;right:0;bottom:${mock ? 56 : 24}px;text-align:center"><span style="display:inline-block;max-width:1140px;background:rgba(0,0,0,.66);color:#fff;font-size:25px;line-height:1.32;padding:5px 14px;border-radius:6px">${esc(c.text)}</span></div>`, true);
        layers.push({ f, en: `between(t,${c.a.toFixed(2)},${c.b.toFixed(2)})` });
      }
    }
    if (mock) layers.push({ f: await png(`stamp${n}.png`, band("top") + band("bottom"), true), en: null });
    let fc = `[0:v]${base}[v0]`;
    layers.forEach((l, k) => { fc += `;[v${k}][${k + 1}:v]overlay=0:0${l.en ? `:enable='${l.en}'` : ""}[v${k + 1}]`; });
    ff(["-ss", s.offset.toFixed(2), "-i", rel(s.raw), ...layers.flatMap((l) => ["-i", l.f]), "-filter_complex", fc, "-map", `[v${layers.length}]`, "-t", String(s.dur), ...ENC, `scene${n}.mp4`], work);
  } else {
    const vf = `${base}${subs ? `,subtitles=subs${n}.srt:force_style='${style}'` : ""}${stampFilter}`;
    ff(["-ss", s.offset.toFixed(2), "-i", rel(s.raw), "-vf", vf, "-t", String(s.dur), ...ENC, `scene${n}.mp4`], work);
  }
  parts.push(join(work, `scene${n}.mp4`));
  clock += s.dur;
}
const ec = manifest.cards.end;
parts.push(await card("card-end", ec.seconds, [
  { text: ec.headline, color: lime, size: 80, y: 220 },
  { text: ec.repo, color: "white", size: 38, y: 345 },
  { text: ec.line.replace("{liveDemo}", liveDemo), color: "0xb9c7d0", size: 30, y: 420 },
]));
await browser.close();

mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(join(work, "list.txt"), parts.map((p) => `file '${p.replace(/\\/g, "/")}'`).join("\n"), "utf8");
if (voicePath) {
  ff(["-f", "concat", "-safe", "0", "-i", "list.txt", "-c", "copy", "silent.mp4"], work);
  const dl = Math.round((tc.seconds + LEAD) * 1000);
  ff(["-i", "silent.mp4", "-i", "voice.wav", "-filter_complex", `[1:a]adelay=${dl}|${dl},apad,aresample=48000,aformat=channel_layouts=stereo[a]`, "-map", "0:v", "-map", "[a]", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-shortest", "-movflags", "+faststart", outPath], work);
} else ff(["-f", "concat", "-safe", "0", "-i", "list.txt", "-c", "copy", "-movflags", "+faststart", outPath], work);
const srtPath = outPath.replace(/\.mp4$/, ".srt");
if (subsOn && mode !== "silent") writeFileSync(srtPath, globalSrt.map((r, k) => r.replace(/^\d+/, String(k + 1))).join("\n"), "utf8");

const total = duration(outPath);
log("---- result ----");
log(`file     ${outPath}`);
log(mode === "silent" ? "SILENT recording (no voice yet): record your voice from scripts/video/teleprompter.md, then re-run with --voice <file>" : subsOn ? `subtitles ${srtPath}` : "subtitles off");
for (const s of scenes) log(`${s.id.padEnd(14)} ${mode === "silent" ? "est.read" : "voice"} ${s.speech.toFixed(1)} s  scene ${s.dur.toFixed(1)} s${s.extended ? "  (extended)" : ""}`);
log(`cards    ${cardSec} s`);
log(`MODE     ${mode}${mode === "tts" ? " (synthetic voice, rehearsal)" : ""}`);
log(`TOTAL    ${total.toFixed(1)} s${mock ? "   [REHEARSAL, MOCK DATA: do not submit]" : ""}`);
if (!flag("--keep")) for (const f of readdirSync(work)) if (/^rec\d+$/.test(f)) rmSync(join(work, f), { recursive: true, force: true });
if (total > manifest.maxTotalSec) fail(`total ${total.toFixed(1)} s exceeds the ${manifest.maxTotalSec} s limit`);
