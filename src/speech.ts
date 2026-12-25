/**
 * Card playback through the AI Host's speech endpoint.
 *
 * This plugin still opens no socket: the request, the key and the provider row
 * live in the host, and this file only turns a card into text, asks for audio
 * and plays it. That boundary is what lets the same voice serve every domain
 * plugin without a second credential store.
 *
 * Audio is cached by content hash, so re-hearing a card costs nothing and an
 * edited card is read again instead of playing yesterday's answer.
 */

import { Notice, type App } from "obsidian";
import { API_VERSION, PLUGIN_IDS, getApi, type VersionedApi } from "../sdk/src/api";
import type { Card } from "../sdk/src/types";
import {
  cardAnswerSpeech,
  cardQuestionSpeech,
  splitSpeech,
  speechCacheName,
  speechCachePath,
  type SpeechFormat,
  type SpeechPhase,
} from "../sdk/src/speech";
import { localTtsUnavailableReason, synthesizeLocalWav } from "./localTts";
import type SfcFlashcards from "./main";

/** The one host method playback needs; absent on hosts older than 0.3.0. */
export interface HostSpeechApi extends VersionedApi {
  speak?(request: {
    text: string;
    voiceId?: string;
    format?: string;
  }): Promise<{ ok: true; audio: ArrayBuffer; mime: string } | { ok: false; error: string }>;
}

export interface SpeechGate {
  ok: boolean;
  message: string;
}

/** Whether playback is possible at all, and why not when it is not. */
export function speechGate(app: App): SpeechGate {
  const api = getApi<HostSpeechApi>(app, PLUGIN_IDS.ai, API_VERSION);
  if (!api) {
    return {
      ok: false,
      message: "朗读需要启用「AI Host」（sfc-ai），并在它的设置里填好 DeepSeek 的 Key。",
    };
  }
  if (typeof api.speak !== "function") {
    return { ok: false, message: "AI Host 版本太旧，还没有语音接口。请把它升级到 0.3.0 以上。" };
  }
  return { ok: true, message: "由 AI Host 合成语音。" };
}

const WAV_FORMAT: SpeechFormat = "wav";

export class SpeechService {
  private audio: HTMLAudioElement | null = null;
  /** Resolves the in-flight playback promise when something stops it. */
  private finish: (() => void) | null = null;
  private lastAutoKey: string | null = null;

  constructor(private readonly plugin: SfcFlashcards) {}

  /** Speak one face of a card. Errors surface as a Notice, never as a throw. */
  async speakCard(card: Card, phase: SpeechPhase): Promise<void> {
    const maxChars = this.plugin.store.settings.speechMaxChars;
    const text = phase === "question" ? cardQuestionSpeech(card, maxChars) : cardAnswerSpeech(card, maxChars);
    await this.speak(text, card.id, phase);
  }

  /**
   * Speak the question once per card when the setting is on.
   *
   * Guarded by a key, because a card is re-rendered several times while it is on
   * screen (reveal, grading) and re-reading it each time would be unusable.
   */
  async autoSpeak(card: Card): Promise<void> {
    if (!this.plugin.store.settings.speechAutoPlay) return;
    const key = card.id + ":question";
    if (this.lastAutoKey === key) return;
    this.lastAutoKey = key;
    await this.speakCard(card, "question");
  }

  /** Speak the answer right after grading, when the setting is on. */
  async autoAnswer(card: Card): Promise<void> {
    if (!this.plugin.store.settings.speechAutoAnswer) return;
    const key = card.id + ":answer";
    if (this.lastAutoKey === key) return;
    this.lastAutoKey = key;
    await this.speakCard(card, "answer");
  }

  /**
   * Synthesize a batch into the cache folder without playing it.
   *
   * This is what makes "listen while walking" work: the audio is already on disk
   * before the walk starts, so playback costs no network and no wait. Cards are
   * counted whether or not their clip was cached already (a cache hit is a
   * success), and one broken card never stops the batch.
   */
  async warm(cards: Card[], onProgress?: (done: number, total: number) => void): Promise<{ done: number; failed: number }> {
    if (!this.plugin.store.settings.speechCacheFolder) {
      new Notice("先在设置里填一个语音缓存目录，批量生成才有意义。");
      return { done: 0, failed: cards.length };
    }
    const reason = this.engineUnavailableReason();
    if (reason) {
      new Notice(reason);
      return { done: 0, failed: cards.length };
    }
    const settings = this.plugin.store.settings;
    const engine = this.engine();
    const variant = engine === "local" ? "local" : settings.speechVoice;
    let done = 0;
    let failed = 0;
    for (const card of cards) {
      for (const phase of ["question", "answer"] as SpeechPhase[]) {
        const text = phase === "question" ? cardQuestionSpeech(card, settings.speechMaxChars) : cardAnswerSpeech(card, settings.speechMaxChars);
        const pieces = splitSpeech(text, settings.speechMaxChars);
        try {
          for (const piece of pieces) {
            const name = speechCacheName(card.id, phase, piece, WAV_FORMAT, variant);
            const path = speechCachePath(settings.speechCacheFolder, name);
            if (await this.readBinary(path)) continue;
            const audio = engine === "local" ? await synthesizeLocalWav(piece) : await this.requestHostAudio(piece);
            await this.writeBinary(path, audio);
          }
        } catch (error) {
          failed += 1;
          console.warn("[sfc-flashcards] 语音缓存失败", card.id, phase, error);
        }
      }
      done += 1;
      onProgress?.(done, cards.length);
    }
    return { done, failed };
  }

  stop(): void {
    const finish = this.finish;
    this.finish = null;
    finish?.();
  }

  private async speak(text: string, cardId: string, phase: SpeechPhase): Promise<void> {
    const reason = this.engineUnavailableReason();
    if (reason) {
      new Notice(reason);
      return;
    }
    const pieces = splitSpeech(text, this.plugin.store.settings.speechMaxChars);
    if (!pieces.length) {
      new Notice("这张卡没有可以朗读的文字。");
      return;
    }
    this.stop();
    try {
      for (const piece of pieces) {
        const audio = await this.audioFor(piece, cardId, phase);
        await this.play(audio);
      }
    } catch (error) {
      new Notice("朗读失败：" + (error instanceof Error ? error.message : String(error)));
    }
  }

  /**
   * Which reader this card would use, and why it cannot.
   *
   * `auto` prefers the host (better voice, costs a key) and falls back to the
   * system voice, so "朗读" is never a button that only works after a setup step
   * the user has not done. The explicit choices are for people who want one.
   */
  private engine(): "host" | "local" {
    const engine = this.plugin.store.settings.speechEngine;
    if (engine === "local") return "local";
    if (engine === "host") return "host";
    return speechGate(this.plugin.app).ok ? "host" : "local";
  }

  private engineUnavailableReason(): string | null {
    if (this.engine() === "local") return localTtsUnavailableReason();
    const gate = speechGate(this.plugin.app);
    return gate.ok ? null : gate.message;
  }

  /** Cache first, synthesis second. A failed cache read is not a failure to speak. */
  private async audioFor(text: string, cardId: string, phase: SpeechPhase): Promise<ArrayBuffer> {
    const settings = this.plugin.store.settings;
    const engine = this.engine();
    const variant = engine === "local" ? "local" : settings.speechVoice;
    const name = speechCacheName(cardId, phase, text, WAV_FORMAT, variant);
    const path = speechCachePath(settings.speechCacheFolder, name);
    if (settings.speechCacheFolder) {
      const cached = await this.readBinary(path);
      if (cached) return cached;
    }
    const audio = engine === "local" ? await synthesizeLocalWav(text) : await this.requestHostAudio(text);
    if (settings.speechCacheFolder) await this.writeBinary(path, audio);
    return audio;
  }

  private async requestHostAudio(text: string): Promise<ArrayBuffer> {
    const app = this.plugin.app;
    const api = getApi<HostSpeechApi>(app, PLUGIN_IDS.ai, API_VERSION);
    if (!api || typeof api.speak !== "function") throw new Error(speechGate(app).message);
    const result = await api.speak({ text, voiceId: this.plugin.store.settings.speechVoice, format: WAV_FORMAT });
    if (!result.ok) throw new Error(result.error);
    return result.audio;
  }

  private async readBinary(path: string): Promise<ArrayBuffer | null> {
    const app = this.plugin.app;
    if (!app.vault.getAbstractFileByPath(path)) return null;
    try {
      return await app.vault.adapter.readBinary(path);
    } catch {
      return null;
    }
  }

  /** Write the audio, creating each missing folder segment. */
  private async writeBinary(path: string, data: ArrayBuffer): Promise<void> {
    const app = this.plugin.app;
    const segments = path.split("/").slice(0, -1);
    let current = "";
    for (const segment of segments) {
      current = current ? current + "/" + segment : segment;
      if (!app.vault.getAbstractFileByPath(current)) {
        try {
          await app.vault.createFolder(current);
        } catch {
          // A concurrent create is fine; a real permission problem surfaces on write.
        }
      }
    }
    try {
      if (app.vault.getAbstractFileByPath(path)) await app.vault.adapter.writeBinary(path, data);
      else await app.vault.createBinary(path, data);
    } catch (error) {
      // The cache is an optimization: keep playing the bytes we already have.
      console.warn("[sfc-flashcards] 语音缓存写入失败", error);
    }
  }

  /**
   * One audio element at a time; stopping resolves the waiting promise.
   *
   * Every path that ends playback goes through `settle`, because the element
   * must be paused and its blob URL released even when the user skipped the
   * card mid-sentence -- a leaked URL keeps the whole buffer alive.
   */
  private play(buffer: ArrayBuffer): Promise<void> {
    return new Promise((resolve, reject) => {
      const blob = new Blob([buffer], { type: "audio/wav" });
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      let settled = false;
      const settle = () => {
        if (settled) return false;
        settled = true;
        audio.onended = null;
        audio.onerror = null;
        audio.pause();
        audio.src = "";
        URL.revokeObjectURL(url);
        if (this.audio === audio) this.audio = null;
        if (this.finish === stopThis) this.finish = null;
        return true;
      };
      const stopThis = () => {
        if (settle()) resolve();
      };
      this.audio = audio;
      this.finish = stopThis;
      audio.onended = () => {
        if (settle()) resolve();
      };
      audio.onerror = () => {
        if (settle()) reject(new Error("音频无法播放"));
      };
      void audio.play().catch((error: unknown) => {
        if (settle()) reject(error instanceof Error ? error : new Error(String(error)));
      });
    });
  }
}
