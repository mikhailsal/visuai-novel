/* global document */

import { shouldAutoEnableMusic } from "./player-controls.js";

export function bindMusicControls({ el, game, music }) {
  let change = 0;
  function setMuted(muted) {
    const current = ++change;
    game.muted = muted;
    el.musicSwitch.checked = !muted;
    if (muted) music.disable();
    else
      void music.enable().catch(() => {
        if (change === current) setMuted(true);
      });
  }
  const enable = () => setMuted(false);
  el.musicSwitch.addEventListener("change", () =>
    setMuted(!el.musicSwitch.checked),
  );
  el.soundVolume.addEventListener("input", () =>
    music.setVolume(Number(el.soundVolume.value)),
  );
  document.addEventListener(
    "pointerdown",
    (event) =>
      shouldAutoEnableMusic(event.target, {
        ...game,
        gameVisible: !el.game.hidden,
      }) && enable(),
    { once: true },
  );
  return { enable };
}
