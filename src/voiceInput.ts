/**
 * Desktop voice input: Windows' own speech recognizer, no network and no native
 * addon.
 *
 * ## Why System.Speech and not a bundled model
 *
 * The requirement is "a recording becomes text on this machine". Windows ships
 * a dictation engine with every installed speech language, it is what the
 * accessibility tools use, and it costs the plugin nothing to bundle. A model
 * file or a cloud endpoint would each add something this project refuses: a
 * download, or a network path out of a domain plugin.
 *
 * ## Why the platform check is first, and the require is lazy
 *
 * Obsidian mobile has no Node runtime. A top-level `import child_process` would
 * make the plugin fail to load before any UI existed, so every Node module is
 * loaded inside the function that needs it and `Platform.isDesktop` is checked
 * before that. `tools/check-mobile.mjs` keeps this file on its allowlist for
 * exactly that shape (the Lead wires the entry; see the module's comment there).
 *
 * ## Why the transcript comes back base64
 *
 * Windows PowerShell's stdout code page is not reliably UTF-8 -- on a Chinese
 * system it is often GBK, which turns a transcript into mojibake before Node
 * ever sees it. The script therefore writes the UTF-8 bytes of the transcript
 * as base64 and this side decodes it, so the text is independent of the console
 * encoding.
 *
 * ## Why the recognizer is probed before it is used
 *
 * `InstalledRecognizers()` can be empty for a language the user never added.
 * Letting the engine throw would surface a raw HRESULT; probing first lets the
 * UI say which language is missing and where to add it. The answer is cached
 * per language, because the set of installed recognizers cannot change while
 * the app is running.
 */

import { Platform } from "obsidian";
import type { ChildProcess } from "node:child_process";

type NodeFs = typeof import("node:fs");
type NodeOs = typeof import("node:os");
type ChildProcessModule = typeof import("node:child_process");

/** The language a Chinese user is overwhelmingly likely to dictate in. */
export const DEFAULT_VOICE_LANGUAGE = "zh-CN";

/** A stuck recognizer must not leave a recording modal spinning forever. */
export const VOICE_TRANSCRIBE_TIMEOUT_MS = 30_000;

/** BCP-47-ish tags only; the value is embedded in a PowerShell string literal. */
const LANGUAGE_PATTERN = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;

let cachedFs: NodeFs | null = null;
let cachedOs: NodeOs | null = null;
let cachedChildProcess: ChildProcessModule | null = null;

function nodeFs(): NodeFs {
  if (!cachedFs) cachedFs = require("fs") as NodeFs;
  return cachedFs;
}

function nodeOs(): NodeOs {
  if (!cachedOs) cachedOs = require("os") as NodeOs;
  return cachedOs;
}

function childProcessForVoice(): ChildProcessModule {
  if (!cachedChildProcess) cachedChildProcess = require("child_process") as ChildProcessModule;
  return cachedChildProcess;
}

/**
 * Why voice input cannot work here, or null when it can.
 *
 * Exported so the UI can disable the microphone button with the same sentence
 * the error path would throw, instead of offering a button that always fails.
 * It is synchronous on purpose: the platform is known without a probe.
 */
export function voiceInputUnavailableReason(): string | null {
  if (Platform.isMobile || !Platform.isDesktop) {
    return "语音转写只在桌面版 Obsidian 可用。";
  }
  if (typeof process === "undefined" || process.platform !== "win32") {
    return "语音转写目前只支持 Windows 桌面端（使用 Windows 自带的语音识别）。";
  }
  if (typeof require !== "function") {
    return "当前 Obsidian 运行环境没有 require，无法调用 Windows 语音识别。";
  }
  return null;
}

/**
 * Is a recognizer for `language` installed?
 *
 * Resolves false on any other platform, for an invalid language tag, or when
 * PowerShell cannot be started -- the caller's next step is the same in all
 * three cases. Successful and "recognizer missing" answers are cached; a
 * transient failure is not, so a retry after fixing the environment can work
 * without a plugin reload.
 */
export async function canTranscribe(language?: string): Promise<boolean> {
  if (voiceInputUnavailableReason()) return false;
  let code: string;
  try {
    code = normalizeLanguage(language);
  } catch {
    return false;
  }
  const known = availability.get(code);
  if (known !== undefined) return known;
  const running = inflight.get(code);
  if (running) return running;

  const task = probeRecognizer(code)
    .then((answer) => {
      if (answer !== null) availability.set(code, answer);
      return answer === true;
    })
    .catch(() => false)
    .finally(() => {
      inflight.delete(code);
    });
  inflight.set(code, task);
  return task;
}

/**
 * Transcribe one WAV file (PCM16 mono is what `wav.ts` writes).
 *
 * Throws with an actionable sentence on every failure path: platform, missing
 * recognizer, timeout, and the recognizer's own error. Resolves to the text,
 * which is empty when the engine heard only silence -- an empty transcript is a
 * result the UI can show, not an exception.
 */
export async function transcribeWav(
  wav: ArrayBuffer,
  language: string = DEFAULT_VOICE_LANGUAGE,
): Promise<string> {
  const unavailable = voiceInputUnavailableReason();
  if (unavailable) throw new Error(unavailable);
  if (!(wav instanceof ArrayBuffer) || wav.byteLength === 0) {
    throw new Error("录音数据为空，无法转写。");
  }
  const code = normalizeLanguage(language);
  if (!(await canTranscribe(code))) throw missingRecognizer(code);

  const fs = nodeFs();
  const path = tempWavPath();
  try {
    fs.writeFileSync(path, Buffer.from(wav));
    const result = await runPowerShell(buildTranscribeScript(code, path), VOICE_TRANSCRIBE_TIMEOUT_MS);
    if (result.code === 0) return decodeTranscript(result.stdout);
    if (result.code === 3) throw missingRecognizer(code);
    const detail = result.stderr.trim();
    throw new Error(
      `Windows 语音识别失败${result.code === null ? "" : `（退出码 ${result.code}）`}${detail ? `：${detail}` : "。"}`,
    );
  } finally {
    // The recording is private data. Even a crash path should not leave it in
    // %TEMP%, so cleanup is best-effort but unconditional.
    try {
      fs.rmSync(path, { force: true });
    } catch {
      /* the OS will eventually clean its temp directory */
    }
  }
}

// ---------------------------------------------------------------------------
// Recognizer availability
// ---------------------------------------------------------------------------

const availability = new Map<string, boolean>();
const inflight = new Map<string, Promise<boolean>>();

/** true/false for a definitive probe, null when the probe itself failed. */
async function probeRecognizer(language: string): Promise<boolean | null> {
  try {
    const result = await runPowerShell(buildProbeScript(language), VOICE_TRANSCRIBE_TIMEOUT_MS);
    if (result.code === 0) return true;
    if (result.code === 3) return false;
    return null;
  } catch {
    return null;
  }
}

function normalizeLanguage(language?: string): string {
  const trimmed = typeof language === "string" ? language.trim() : "";
  if (!trimmed) return DEFAULT_VOICE_LANGUAGE;
  if (!LANGUAGE_PATTERN.test(trimmed)) {
    throw new Error(`语言代码「${trimmed}」不合法，应类似 zh-CN。`);
  }
  return trimmed;
}

function missingRecognizer(language: string): Error {
  return new Error(
    `没有找到 ${language} 的 Windows 语音识别器。请在「设置 → 时间和语言 → 语言和区域」里为该语言安装语音识别，或换一个已安装的语言。`,
  );
}

// ---------------------------------------------------------------------------
// PowerShell
// ---------------------------------------------------------------------------

interface PowerShellResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

/**
 * Run one PowerShell script with no profile and no interactive host.
 *
 * `-EncodedCommand` takes UTF-16LE base64, which sidesteps every quoting layer
 * between Node and Windows: paths and language tags are data, not spliced
 * command text. The process is spawned directly (no `shell: true`), so there is
 * no cmd.exe in the middle to re-parse anything.
 */
function runPowerShell(script: string, timeoutMs: number): Promise<PowerShellResult> {
  const { spawn } = childProcessForVoice();
  return new Promise((resolve, reject) => {
    let child: ChildProcess;
    try {
      child = spawn(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-EncodedCommand", encodeCommand(script)],
        { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
      );
    } catch (error) {
      reject(error instanceof Error ? error : new Error(String(error)));
      return;
    }

    let timer: ReturnType<typeof setTimeout> | null = null;
    let settled = false;
    let stdout = "";
    let stderr = "";
    const finish = (error: Error | null, result?: PowerShellResult): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (error) reject(error);
      else resolve(result as PowerShellResult);
    };

    timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* already gone */
      }
      finish(new Error(`语音识别超时（${Math.round(timeoutMs / 1000)} 秒）。`));
    }, timeoutMs);

    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr?.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      finish(error instanceof Error ? error : new Error(String(error)));
    });
    child.on("close", (code) => {
      finish(null, { code, stdout, stderr });
    });
  });
}

function encodeCommand(script: string): string {
  return Buffer.from(script, "utf16le").toString("base64");
}

function buildProbeScript(language: string): string {
  const tag = singleQuote(language);
  return [
    "$ErrorActionPreference = 'Stop'",
    "try {",
    "  Add-Type -AssemblyName System.Speech",
    `  $culture = [System.Globalization.CultureInfo]::new('${tag}')`,
    "  $found = [System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers() | Where-Object { $_.Culture.Name -eq $culture.Name }",
    "  if ($null -ne $found) { exit 0 }",
    "  exit 3",
    "} catch {",
    "  exit 1",
    "}",
  ].join("\n");
}

function buildTranscribeScript(language: string, wavPath: string): string {
  const tag = singleQuote(language);
  const path = singleQuote(wavPath);
  return [
    "$ErrorActionPreference = 'Stop'",
    "try {",
    "  Add-Type -AssemblyName System.Speech",
    `  $culture = [System.Globalization.CultureInfo]::new('${tag}')`,
    "  $recognizer = [System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers() | Where-Object { $_.Culture.Name -eq $culture.Name } | Select-Object -First 1",
    "  if ($null -eq $recognizer) { exit 3 }",
    "  $engine = [System.Speech.Recognition.SpeechRecognitionEngine]::new($recognizer)",
    "  try {",
    "    $engine.LoadGrammar([System.Speech.Recognition.DictationGrammar]::new())",
    `    $engine.SetInputToWaveFile('${path}')`,
    "    $result = $engine.Recognize()",
    "    if ($null -eq $result) { $text = '' } else { $text = $result.Text }",
    "    $bytes = [System.Text.Encoding]::UTF8.GetBytes($text)",
    "    [Console]::Out.Write([Convert]::ToBase64String($bytes))",
    "  } finally {",
    "    $engine.Dispose()",
    "  }",
    "} catch {",
    "  [Console]::Error.Write($_.Exception.Message)",
    "  exit 1",
    "}",
  ].join("\n");
}

/** One-quoted PowerShell literal; a literal quote is doubled, as PowerShell expects. */
function singleQuote(value: string): string {
  return value.replace(/'/g, "''");
}

/** PowerShell writes base64; tolerate a stray warning line before it. */
function decodeTranscript(stdout: string): string {
  const lines = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const encoded = [...lines].reverse().find((line) => /^[A-Za-z0-9+/]+={0,2}$/.test(line));
  if (!encoded) return "";
  return Buffer.from(encoded, "base64").toString("utf8").trim();
}

function tempWavPath(): string {
  const dir = nodeOs().tmpdir();
  const separator = dir.endsWith("/") || dir.endsWith("\\") ? "" : "/";
  return `${dir}${separator}sfc-voice-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}.wav`;
}
