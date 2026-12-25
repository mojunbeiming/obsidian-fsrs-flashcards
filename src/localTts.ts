/**
 * Offline fallback: Windows' own speech synthesizer.
 *
 * ## Why a fallback exists at all
 *
 * DeepSeek's voice is the better read, but it needs an AI Host, a key and a
 * network round trip. "Read this card to me" should still work on a plane, with
 * no account, and on the day the API changes. Windows ships a Chinese voice
 * (Microsoft Huihui Desktop on this machine), so the fallback costs the plugin
 * nothing to bundle.
 *
 * ## Why the PowerShell script and the lazy require look like voiceInput.ts
 *
 * Same three reasons: mobile has no Node runtime, PowerShell's stdout is not
 * reliably UTF-8, and a top-level `node:*` import would break the mobile build.
 * The text goes in through stdin so no quoting rule can break it, and the WAV
 * comes back as base64 so the bytes survive a GBK console.
 */

import { Platform } from "obsidian";
import type { ChildProcess } from "node:child_process";

type ChildProcessModule = typeof import("node:child_process");

export const LOCAL_TTS_TIMEOUT_MS = 30_000;

/** Base64 of a short WAV is small; a minute of speech is a few megabytes. */
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

let cachedChildProcess: ChildProcessModule | null = null;

function childProcess(): ChildProcessModule {
  if (!cachedChildProcess) cachedChildProcess = require("child_process") as ChildProcessModule;
  return cachedChildProcess;
}

/** Why local synthesis cannot run here, or null when it can. */
export function localTtsUnavailableReason(): string | null {
  if (!Platform.isDesktop || Platform.isMobile) return "本地朗读只在桌面版 Obsidian 可用。";
  if (typeof process === "undefined" || process.platform !== "win32") {
    return "本地朗读目前只支持 Windows 桌面端（使用系统自带的语音合成）。";
  }
  if (typeof require !== "function") return "当前运行环境没有 require，无法调用系统语音合成。";
  return null;
}

/**
 * Synthesize `text` into WAV bytes with the system voice.
 *
 * Throws with a sentence the UI can show: a missing system voice is a real
 * possibility on a stripped Windows install, and "Unable to cast COM object" is
 * not an answer a user can act on.
 */
export async function synthesizeLocalWav(text: string, timeoutMs: number = LOCAL_TTS_TIMEOUT_MS): Promise<ArrayBuffer> {
  const reason = localTtsUnavailableReason();
  if (reason) throw new Error(reason);
  const clean = (text ?? "").trim();
  if (!clean) throw new Error("没有要朗读的文字。");

  const script = [
    "$ErrorActionPreference = 'Stop'",
    // Node writes UTF-8 into stdin; without this the console codepage mangles it.
    "[Console]::InputEncoding = New-Object System.Text.UTF8Encoding $false",
    "Add-Type -AssemblyName System.Speech",
    "$text = [Console]::In.ReadToEnd()",
    "$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer",
    "$voice = $synth.GetInstalledVoices() | Where-Object { $_.Enabled -and $_.VoiceInfo.Culture.Name -like 'zh-*' } | Select-Object -First 1",
    "if (-not $voice) { throw '系统里没有中文语音。请到 Windows 设置 → 时间和语言 → 语音 添加中文语音包。' }",
    "$synth.SelectVoice($voice.VoiceInfo.Name)",
    "$path = Join-Path ([System.IO.Path]::GetTempPath()) ('sfc-tts-' + [guid]::NewGuid().ToString() + '.wav')",
    "try {",
    "  $synth.SetOutputToWaveFile($path)",
    "  $synth.Speak($text)",
    "  $synth.Dispose()",
    "  $bytes = [System.IO.File]::ReadAllBytes($path)",
    "  [Convert]::ToBase64String($bytes)",
    "} finally {",
    "  if (Test-Path $path) { Remove-Item $path -Force }",
    "}",
  ].join("; ");

  const stdout = await runPowerShell(script, clean, timeoutMs);
  const base64 = stdout.trim();
  if (!base64) throw new Error("系统语音合成没有返回音频。");
  const buffer = Buffer.from(base64, "base64");
  if (!buffer.length) throw new Error("系统语音合成返回了空音频。");
  // Copy out of the pooled Buffer so the caller gets a plain ArrayBuffer.
  const copy = new ArrayBuffer(buffer.length);
  new Uint8Array(copy).set(buffer);
  return copy;
}

function runPowerShell(script: string, stdin: string, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const { spawn } = childProcess();
    const child: ChildProcess = spawn(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script],
      { windowsHide: true },
    );
    const chunks: Buffer[] = [];
    const errors: Buffer[] = [];
    let bytes = 0;
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      reject(new Error("系统语音合成超时。"));
    }, timeoutMs);

    child.stdout?.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > MAX_OUTPUT_BYTES) {
        child.kill();
        return;
      }
      chunks.push(chunk);
    });
    child.stderr?.on("data", (chunk: Buffer) => errors.push(chunk));
    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error("无法启动 PowerShell：" + error.message));
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0) resolve(Buffer.concat(chunks).toString("utf8"));
      else {
        const detail = Buffer.concat(errors).toString("utf8").trim();
        reject(new Error(detail || "系统语音合成失败（退出码 " + code + "）。"));
      }
    });
    child.stdin?.end(stdin, "utf8");
  });
}
