/** Original short cues: a reading click, a two-note tram bell, and a resolving final chord. */
const arrangements = {
  advance: [[0, 820, 480, 0.038, "triangle"]],
  choice: [
    [0, 740, 733, 0.14, "sine"],
    [0.068, 1109, 1104, 0.19, "sine"],
  ],
  ending: [
    [0, 392, 392, 0.32, "sine"],
    [0.095, 494, 494, 0.39, "sine"],
    [0.19, 587, 587, 0.54, "sine"],
  ],
};

export function playCue(context, volume, cue) {
  if (!context || context.state !== "running" || volume <= 0) return;
  for (const [offset, from, to, duration, type] of arrangements[cue] ?? []) {
    const start = context.currentTime + offset;
    const end = start + duration;
    const tone = context.createOscillator();
    const envelope = context.createGain();
    tone.type = type;
    tone.frequency.setValueAtTime(from, start);
    tone.frequency.exponentialRampToValueAtTime(to, end);
    envelope.gain.setValueAtTime(0.0001, start);
    envelope.gain.exponentialRampToValueAtTime(
      0.13 * volume + 0.0001,
      start + 0.006,
    );
    envelope.gain.exponentialRampToValueAtTime(0.0001, end);
    tone.connect(envelope).connect(context.destination);
    tone.onended = () => {
      tone.disconnect();
      envelope.disconnect();
    };
    tone.start(start);
    tone.stop(end);
  }
}
