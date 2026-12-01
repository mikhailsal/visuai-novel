/* global AudioContext, window */

import { playCue } from "./effects.js";

export class MusicPlayer {
  constructor() {
    this.active = null;
    this.context = null;
    this.enabled = false;
    this.target = null;
    this.volume = 0.34;
    this.version = 0;
    this.buffers = new Map();
  }

  async enable() {
    this.enabled = true;
    this.context ??= new AudioContext();
    await this.context.resume();
    if (this.target) await this.start(this.target);
  }

  disable() {
    this.enabled = false;
    if (!this.active) return;
    this.fade(this.active, 0, true);
  }

  async select(url) {
    this.target = url;
    if (this.active?.url === url || !this.enabled) return;
    await this.start(url);
  }

  silence() {
    this.target = null;
    if (this.active) this.fade(this.active, 0, true);
  }

  cue(kind) {
    if (this.enabled) playCue(this.context, this.volume, kind);
  }

  setVolume(volume) {
    this.volume = volume;
    if (!this.active || !this.enabled) return;
    this.active.gain.gain.setTargetAtTime(
      volume,
      this.context.currentTime,
      0.05,
    );
  }

  async start(url) {
    const version = ++this.version;
    const context = this.context;
    if (!context) return;
    let loading = this.buffers.get(url);
    if (!loading) {
      loading = fetch(url)
        .then((response) => {
          if (!response.ok) throw new Error("Music unavailable");
          return response.arrayBuffer();
        })
        .then((bytes) => context.decodeAudioData(bytes));
      this.buffers.set(url, loading);
    }
    let buffer;
    try {
      buffer = await loading;
    } catch {
      this.buffers.delete(url);
      return;
    }
    if (!this.enabled || version !== this.version || this.target !== url)
      return;
    const gain = context.createGain();
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    source.connect(gain).connect(context.destination);
    const next = { gain, source, url };
    gain.gain.setValueAtTime(0, context.currentTime);
    source.start();
    this.fade(next, this.volume, false);
    if (this.active) this.fade(this.active, 0, true);
    this.active = next;
  }

  fade(item, level, stop) {
    const { currentTime } = this.context;
    item.gain.gain.cancelScheduledValues(currentTime);
    item.gain.gain.setValueAtTime(item.gain.gain.value, currentTime);
    item.gain.gain.linearRampToValueAtTime(level, currentTime + 0.45);
    if (stop) {
      window.setTimeout(() => item.source.stop(), 500);
      if (this.active === item) this.active = null;
    }
  }
}
