/* global AudioContext */

const preferenceKey = "visual-novel-voice";
const pcmRate = 24_000;
const startFrames = Math.round(pcmRate * 0.11);

export function budgetText(voice) {
  if (!voice?.enabled) return "Озвучка недоступна для этой истории.";
  return `Озвучка: $${Number(voice.spentUsd || 0).toFixed(2)} из $${Number(voice.budgetUsd || 0).toFixed(2)}`;
}

export function joinPcm(carry, chunk) {
  const bytes = new Uint8Array(carry.length + chunk.length);
  bytes.set(carry);
  bytes.set(chunk, carry.length);
  const length = bytes.length - (bytes.length % 2);
  return { bytes: bytes.subarray(0, length), carry: bytes.subarray(length) };
}

export function scheduledAt(currentTime, nextTime) {
  return Math.max(nextTime || 0, currentTime + 0.025);
}

function voiceKey(event, gameId) {
  return [gameId, event.turn, event.id].join(":");
}
function savedPreference() {
  try {
    return localStorage.getItem(preferenceKey) === "on";
  } catch {
    return false;
  }
}
function savePreference(enabled) {
  try {
    localStorage.setItem(preferenceKey, enabled ? "on" : "off");
  } catch {
    // Private browsing can deny storage; the in-memory preference still works.
  }
}
function pcmSamples(bytes) {
  const samples = new Float32Array(bytes.length / 2);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let index = 0; index < samples.length; index += 1)
    samples[index] = view.getInt16(index * 2, true) / 32768;
  return samples;
}
async function requestVoice(event, gameId, signal) {
  const response = await fetch("/api/voice", {
    method: "POST",
    headers: {
      Accept: "audio/L16, audio/wav",
      "Content-Type": "application/json",
    },
    signal,
    body: JSON.stringify({ gameId, turn: event.turn, id: event.id }),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.error || "Не удалось озвучить реплику.");
  }
  return { response, spentUsd: response.headers.get("X-Voice-Spent-Usd") };
}

export class VoicePlayer {
  constructor(el) {
    this.el = el;
    this.enabled = savedPreference();
    this.entries = new Map();
    this.sources = new Set();
    this.version = 0;
    this.render();
  }
  update(state) {
    this.voice = state.voice;
    this.gameId = state.gameId;
    if (!this.voice?.enabled) this.cancel();
    this.render();
  }
  toggle() {
    if (!this.voice?.enabled) return;
    this.enabled = !this.enabled;
    savePreference(this.enabled);
    this.message = "";
    if (this.enabled) {
      this.unlock();
      if (this.current) this.display(this.current.event, this.current.gameId);
    } else {
      this.stop();
      this.keep(new Set());
    }
    this.render();
  }
  unlock() {
    if (!this.enabled) return;
    try {
      this.context ??= new AudioContext();
      void this.context.resume().catch(() => this.playbackUnavailable());
    } catch {
      this.playbackUnavailable();
    }
  }
  playbackUnavailable() {
    this.message = "Браузер не запустил озвучку.";
    this.render();
  }
  display(event, gameId, restoring = false) {
    this.current = { event, gameId };
    const key = voiceKey(event, gameId);
    this.stop();
    this.keep(new Set([key]));
    if (restoring || !this.playable(event, gameId)) return;
    const version = this.version;
    void this.load(event, gameId).then((entry) => {
      if (version === this.version && entry && this.current?.event === event)
        this.play(entry, version);
    });
  }
  prefetch(event, gameId) {
    if (!this.context || !this.playable(event, gameId)) return;
    const keys = new Set([voiceKey(event, gameId)]);
    if (this.current)
      keys.add(voiceKey(this.current.event, this.current.gameId));
    this.keep(keys);
    void this.load(event, gameId);
  }
  cancel() {
    this.current = null;
    this.stop();
    this.keep(new Set());
  }
  stop() {
    this.version += 1;
    for (const entry of this.entries.values()) entry.playing = false;
    for (const source of this.sources) {
      try {
        source.stop();
        source.disconnect();
      } catch {
        // A finished AudioBufferSourceNode cannot be stopped twice.
      }
    }
    this.sources.clear();
  }
  keep(keys) {
    for (const [key, entry] of this.entries) {
      if (keys.has(key)) continue;
      entry.controller.abort();
      entry.chunks = [];
      this.entries.delete(key);
    }
  }
  playable(event, gameId) {
    const narrator =
      !event?.data?.speaker || event.data.speaker === "Рассказчик";
    return Boolean(
      this.enabled &&
      this.voice?.enabled &&
      (!narrator || this.voice.narrator !== false) &&
      gameId === this.gameId &&
      event?.id &&
      ["line", "reaction"].includes(event.data?.kind),
    );
  }
  load(event, gameId) {
    const key = voiceKey(event, gameId);
    const known = this.entries.get(key);
    if (known) return known.promise;
    try {
      this.context ??= new AudioContext();
    } catch {
      this.playbackUnavailable();
      return Promise.resolve(null);
    }
    const entry = this.entry(key);
    entry.promise = requestVoice(event, gameId, entry.controller.signal)
      .then(async ({ response, spentUsd }) => {
        if (this.entries.get(key) !== entry) return null;
        if (spentUsd) this.voice.spentUsd = Number(spentUsd);
        if (
          response.headers
            .get("Content-Type")
            ?.toLowerCase()
            .startsWith("audio/l16")
        ) {
          void this.readPcm(entry, response.body);
          return entry;
        }
        entry.buffer = await this.context.decodeAudioData(
          await response.arrayBuffer(),
        );
        return entry;
      })
      .catch((error) => this.failed(entry, error));
    this.entries.set(key, entry);
    return entry.promise;
  }
  entry(key) {
    return {
      carry: new Uint8Array(),
      chunks: [],
      complete: false,
      controller: new AbortController(),
      frames: 0,
      key,
      nextTime: 0,
      playing: false,
    };
  }
  async readPcm(entry, body) {
    try {
      const reader = body?.getReader();
      if (!reader) throw new Error("Сервер не прислал аудиопоток.");
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const joined = joinPcm(entry.carry, value);
        entry.carry = joined.carry;
        if (joined.bytes.length) {
          entry.chunks.push(pcmSamples(joined.bytes));
          entry.frames += joined.bytes.length / 2;
          this.drain(entry);
        }
      }
      if (entry.carry.length) throw new Error("Озвучка получена не полностью.");
      entry.complete = true;
      this.drain(entry);
    } catch (error) {
      this.failed(entry, error);
    }
  }
  failed(entry, error) {
    if (this.entries.get(entry.key) !== entry) return null;
    const wasPlaying = entry.playing;
    this.entries.delete(entry.key);
    entry.chunks = [];
    if (
      !this.current ||
      voiceKey(this.current.event, this.current.gameId) !== entry.key
    )
      return null;
    if (wasPlaying) this.stop();
    this.message = wasPlaying
      ? "Озвучка прервалась. Текст остаётся доступен."
      : error.message;
    this.render();
    return null;
  }
  play(entry, version) {
    if (
      version !== this.version ||
      !this.context ||
      this.entries.get(entry.key) !== entry
    )
      return;
    if (this.context.state !== "running") {
      void this.context
        .resume()
        .then(() => {
          if (version !== this.version) return;
          if (this.context.state === "running") this.play(entry, version);
          else this.playbackUnavailable();
        })
        .catch(() => this.playbackUnavailable());
      return;
    }
    if (entry.buffer) return this.playBuffer(entry.buffer);
    entry.playing = true;
    this.drain(entry);
  }
  drain(entry) {
    if (!entry.playing || this.entries.get(entry.key) !== entry) return;
    if (entry.nextTime && entry.nextTime < this.context.currentTime + 0.02) {
      entry.nextTime = 0;
    }
    if (!entry.nextTime && entry.frames < startFrames && !entry.complete)
      return;
    while (entry.chunks.length) this.schedule(entry, entry.chunks.shift());
  }
  playBuffer(buffer) {
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.context.destination);
    source.onended = () => this.sources.delete(source);
    source.start(this.context.currentTime + 0.025);
    this.sources.add(source);
    this.message = "";
    this.render();
  }
  schedule(entry, samples) {
    const buffer = this.context.createBuffer(1, samples.length, pcmRate);
    buffer.copyToChannel(samples, 0);
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.context.destination);
    source.onended = () => this.sources.delete(source);
    entry.nextTime = scheduledAt(this.context.currentTime, entry.nextTime);
    source.start(entry.nextTime);
    entry.nextTime += samples.length / pcmRate;
    entry.frames -= samples.length;
    this.sources.add(source);
    this.message = "";
    this.render();
  }
  render() {
    const available = Boolean(this.voice?.enabled);
    this.el.voiceSwitch.disabled = !available;
    this.el.voiceSwitch.checked = available && this.enabled;
    const status = this.message || budgetText(this.voice);
    if (this.el.voiceStatus.textContent !== status)
      this.el.voiceStatus.textContent = status;
  }
}
