import { selectTrack } from "../music/selector.js";

export function shouldAutoEnableMusic(target, { gate, gameVisible, muted }) {
  return (
    muted &&
    !gate &&
    gameVisible &&
    !target.closest?.("#sound-button, #mute-button")
  );
}

function selectMusicTrack(music, labels) {
  const selected = selectTrack(labels);
  if (selected === null) music.silence();
  if (selected) void music.select(selected.url);
}

export function musicControls(music) {
  return {
    cue: (kind) => music.cue(kind),
    selectLabels: selectMusicTrack.bind(null, music),
  };
}
