/* global window */

const SECOND = 1_000;
const COLD_DELAY = 60 * SECOND;

export class SceneWait {
  target = null;
  turn = null;
  timing = null;
  localStartedAt = null;
  confirmed = false;
  disconnected = false;

  constructor(elements) {
    this.el = elements;
    window.setInterval(() => this.render(), SECOND);
  }

  begin(turn) {
    this.stop();
    this.turn = turn;
    this.localStartedAt = performance.now();
    this.target = "player";
    this.render();
  }

  confirm() {
    this.confirmed = true;
    this.render();
  }

  sync(snapshot, waiting) {
    if (this.turn !== null && snapshot.turn < this.turn) return;
    const next = snapshot.sceneTiming;
    this.timing = next ? { ...next, syncedAt: performance.now() } : null;
    if (next?.active) {
      this.localStartedAt = null;
      if (waiting) this.target = "player";
    }
    this.disconnected = false;
    this.render();
  }

  opening(snapshot) {
    if (snapshot.phase === "preparing" && this.timing?.active) {
      this.target = "opening";
      this.render();
      return true;
    }
    if (this.target === "opening") this.target = null;
    return false;
  }

  connected() {
    if (!this.disconnected) return;
    this.disconnected = false;
    this.render();
  }

  connectionLost() {
    this.disconnected = true;
    this.render();
  }

  hide() {
    this.target = null;
    this.el.waiting.hidden = true;
  }

  resume(waiting) {
    if (waiting && (this.localStartedAt !== null || this.timing?.active)) {
      this.target = "player";
      this.render();
    }
  }

  stop() {
    this.hide();
    this.turn = null;
    this.localStartedAt = null;
    this.confirmed = false;
    this.disconnected = false;
    if (this.timing) this.timing = { ...this.timing, active: null };
  }

  reset() {
    this.stop();
    this.timing = null;
  }

  render() {
    if (!this.target) return;
    const view = waitView(
      this.timing,
      this.localStartedAt,
      this.disconnected,
      performance.now(),
      this.confirmed,
    );
    if (this.target === "player") {
      this.el.waiting.hidden = !view;
      if (view) {
        this.el.waitingText.textContent = view.text;
        this.el.advanceHint.hidden = true;
      }
    } else if (view) this.el.prepStatus.textContent = view.text;
    if (view && this.el.waitAnnouncement.textContent !== view.announcement)
      this.el.waitAnnouncement.textContent = view.announcement;
  }
}

export function waitView(
  timing,
  localStartedAt,
  disconnected,
  now = performance.now(),
  confirmed = true,
) {
  if (disconnected)
    return {
      active: false,
      announcement: "Связь с сервером прервана. Статус сцены неизвестен.",
      text: "Связь с сервером прервана. Статус сцены неизвестен.",
    };
  const active = timing?.active;
  const elapsed = active
    ? active.elapsedMs + Math.max(0, now - timing.syncedAt)
    : localStartedAt === null
      ? null
      : Math.max(0, now - localStartedAt);
  if (elapsed === null) return null;
  const average = validDuration(timing?.averageMs) ? timing.averageMs : null;
  const hasAverage = average !== null;
  const delayed = isDelayed(elapsed, average);
  const heading = active
    ? phaseText(active.phase)
    : confirmed
      ? "Действие принято. Ждём следующую сцену"
      : "Действие отправляется. Ждём ответа сервера";
  const details = [
    `Прошло ${duration(elapsed)}`,
    hasAverage && `В среднем ${duration(average)}`,
    delayed && delayedText(average),
  ].filter(Boolean);
  const notice = delayed
    ? delayedText(average)
    : active
      ? phaseText(active.phase)
      : confirmed
        ? "Действие принято."
        : "Действие отправляется.";
  return {
    active: Boolean(active),
    announcement: notice,
    text: [heading, ...details].join(" · "),
  };
}

function validDuration(value) {
  return Number.isFinite(value) && value >= 0;
}

function isDelayed(elapsed, average) {
  return average !== null
    ? elapsed >= average + Math.max(10 * SECOND, average * 0.25)
    : elapsed >= COLD_DELAY;
}

function delayedText(average) {
  return average !== null ? "Дольше обычного" : "Ожидание затянулось";
}

function phaseText(phase) {
  return (
    {
      writing: "Рассказчик пишет сцену",
      finishing: "Рассказчик заканчивает сцену",
      repairing: "Рассказчик исправляет сцену",
    }[phase] ?? "Готовим следующую сцену"
  );
}

function duration(ms) {
  const seconds = Math.max(0, Math.floor(ms / SECOND));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
