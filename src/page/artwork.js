/* global Image, document, matchMedia */
import { decodedLayer, discardFrame, dissolve } from "./art-layer.js";

const times = {
  dawn: "Рассвет",
  day: "День",
  dusk: "Сумерки",
  evening: "Вечер",
  morning: "Утро",
  night: "Ночь",
};

export function sceneBackground(
  art,
  { background, time, background_look: look },
) {
  const key = `${background}@${time}`;
  const view = [art?.scene, art?.previousScene].find(
    (scene) =>
      scene?.key === key && scene.backgroundLook === look && scene.background,
  );
  return (
    view?.background ||
    art?.backgrounds?.[key] ||
    Object.entries(art?.backgrounds || {}).find(([id]) =>
      id.startsWith(`${background}@`),
    )?.[1]
  );
}

const portraitMessages = {
  unrequested: "Пока без портрета",
  unavailable: "Портрет пока не удалось получить",
  disabled: "Портреты отключены",
  retrying: "Портрет не получился, пробуем ещё…",
};

function makePortrait(name, requestRetry, isVisible = () => true) {
  const slot = document.createElement("div");
  slot.className = "portrait";
  slot.dataset.castName = name;
  const image = new Image();
  image.alt = name;
  image.className = "hero";
  slot.append(image);
  const placeholder = document.createElement("div");
  placeholder.className = "portrait-status";
  placeholder.hidden = true;
  const caption = document.createElement("strong");
  caption.textContent = name;
  const detail = document.createElement("span");
  detail.setAttribute("role", "status");
  placeholder.append(caption, detail);
  const retry = document.createElement("button");
  retry.type = "button";
  retry.className = "portrait-retry";
  retry.textContent = "Попробовать ещё раз";
  retry.hidden = true;
  retry.addEventListener("click", () => {
    if (!isVisible() || retry.disabled) return;
    retry.disabled = true;
    retry.hidden = true;
    detail.textContent = "Пробуем ещё раз…";
    void requestRetry(name).catch(() => {
      if (!isVisible()) return;
      retry.disabled = false;
      retry.hidden = false;
      detail.textContent = "Портрет пока не удалось получить";
    });
  });
  placeholder.append(retry);
  slot.append(placeholder);
  let painted = false;
  const describe = (status, retryable = true) => {
    if (painted) return;
    placeholder.hidden = false;
    const unavailable = status === "unavailable";
    const message = portraitMessages[status] ?? "Портрет проявляется…";
    if (detail.textContent !== message) detail.textContent = message;
    placeholder.classList.toggle(
      "unavailable",
      unavailable || status === "unrequested",
    );
    retry.hidden = !unavailable || !retryable;
    retry.disabled = false;
  };
  const layer = decodedLayer(
    image,
    (old, next, framing) => {
      if (!isVisible()) return false;
      painted = true;
      placeholder.hidden = true;
      next.dataset.framing = framing || "legacy-full-body";
      dissolve(old, next);
    },
    () => {
      if (isVisible()) describe("unavailable", false);
    },
  );
  const show = (url, framing, status) => {
    if (isVisible()) describe(status);
    return layer.show(url, framing);
  };
  return { slot, show, cancel: layer.cancel, pose: "neutral" };
}

function discardPortrait(slot) {
  slot.remove();
  slot.querySelectorAll(".hero").forEach(discardFrame);
}

function arrangeCast(container, cast, names, createPortrait = makePortrait) {
  const animate =
    container.offsetWidth > 0 &&
    !matchMedia("(prefers-reduced-motion: reduce)").matches;
  const bounds = new Map();
  for (const [name, { slot, cancel }] of cast) {
    const rect = animate && slot.getBoundingClientRect();
    if (names.includes(name)) {
      if (rect) bounds.set(name, rect);
      continue;
    }
    cancel();
    cast.delete(name);
    slot.querySelector(".portrait-status").hidden = true;
    if (!rect) {
      discardPortrait(slot);
      continue;
    }
    // Take the departing figure out of the cast layout before moving its neighbours.
    slot.classList.add("departing");
    slot.setAttribute("aria-hidden", "true");
    slot.style.left = rect.left - container.getBoundingClientRect().left + "px";
    slot.style.width = rect.width + "px";
    container.after(slot);
    const fade = slot.animate([{ opacity: 1 }, { opacity: 0 }], {
      duration: 240,
      fill: "forwards",
    });
    fade.onfinish = fade.oncancel = () => discardPortrait(slot);
  }
  names.forEach((name, index) => {
    for (const departing of container.parentElement?.querySelectorAll(
      ".portrait.departing",
    ) || [])
      if (departing.dataset.castName === name) discardPortrait(departing);
    if (!cast.has(name)) cast.set(name, createPortrait(name));
    const { slot } = cast.get(name);
    if (container.children[index] !== slot)
      container.insertBefore(slot, container.children[index] || null);
  });
  if (!animate) return;
  for (const [name, { slot }] of cast) {
    const before = bounds.get(name);
    const dx = before && before.left - slot.getBoundingClientRect().left;
    if (dx)
      slot.animate(
        [{ transform: `translateX(${dx}px)` }, { transform: "none" }],
        { duration: 360, easing: "ease-out" },
      );
  }
}

function clearCast(container, cast) {
  for (const { slot, cancel } of cast.values()) {
    cancel();
    discardPortrait(slot);
  }
  cast.clear();
  container.parentElement
    ?.querySelectorAll(".portrait.departing")
    .forEach(discardPortrait);
}

export function createArtwork({ el, game, requestPortraitRetry }) {
  const backdrop = decodedLayer(el.backdrop, dissolve);
  const cast = new Map();
  const expression = () => {
    const line = game.current?.data;
    const speaker = cast.get(line?.speaker);
    if (speaker && line.expression) speaker.pose = line.expression;
    const art = game.state?.art;
    return Promise.all(
      Array.from(cast, ([name, portrait]) => {
        const variants = art?.heroes?.[name];
        const pose = variants?.[portrait.pose] ? portrait.pose : "neutral";
        return portrait.show(
          variants?.[pose],
          art?.heroFraming?.[name]?.[pose],
          art?.portraitStatus
            ? (art.portraitStatus[name] ?? "unrequested")
            : undefined,
        );
      }),
    );
  };
  let previousStage, gameId;
  const clear = () => {
    backdrop.reset();
    clearCast(el.cast, cast);
    previousStage = undefined;
  };
  const render = () => {
    const nextGame = game.state?.gameId;
    if (gameId !== undefined && nextGame !== gameId) clear();
    gameId = nextGame;
    const stage =
      game.stage ||
      (game.gate &&
        game.state?.events?.find((event) => event.data.kind === "stage")?.data);
    if (!stage) return;
    const art = game.state?.art;
    const name =
      art?.places?.[stage.background] ||
      stage.background ||
      "Неизвестное место";
    el.location.textContent = [name, times[stage.time]]
      .filter(Boolean)
      .join(". ");
    const previous = game.state?.previousStage?.data;
    const background = backdrop.show(
      sceneBackground(art, stage) ||
        (previous && sceneBackground(art, previous)),
    );
    const names = game.visibleCast || [];
    const stageChanged = stage !== previousStage;
    if (stageChanged && names.length === 0) clearCast(el.cast, cast);
    if (
      names.length !== cast.size ||
      names.some(
        (name, index) => cast.get(name)?.slot !== el.cast.children[index],
      )
    ) {
      arrangeCast(el.cast, cast, names, (name) => {
        let portrait;
        portrait = makePortrait(
          name,
          requestPortraitRetry,
          () => cast.get(name) === portrait,
        );
        return portrait;
      });
    }
    if (stageChanged) {
      for (const portrait of cast.values()) portrait.pose = "neutral";
    }
    previousStage = stage;
    return Promise.all([background, expression()]);
  };
  return { render, clear };
}
