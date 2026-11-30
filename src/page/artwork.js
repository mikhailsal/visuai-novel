/* global Image, document */

const times = {
  dawn: "Рассвет",
  day: "День",
  dusk: "Сумерки",
  evening: "Вечер",
  morning: "Утро",
  night: "Ночь",
};

export function sceneBackground(art, { background, time }) {
  const key = `${background}@${time}`;
  return (
    art?.backgrounds?.[key] ||
    (art?.scene?.key === key && art.scene.background) ||
    Object.entries(art?.backgrounds || {}).find(([id]) =>
      id.startsWith(`${background}@`),
    )?.[1]
  );
}

// Decode off-screen. A later stage can supersede this request while it loads.
export function decodedLayer(image, swap) {
  let pending,
    wanted,
    shown,
    request = 0;
  return (url, framing) => {
    if (url === wanted) return pending;
    wanted = url;
    const version = ++request;
    pending = undefined;
    if (!url || shown === url) return;
    const next = new Image();
    next.src = url;
    pending = next.decode().then(
      () => {
        if (version !== request) return;
        swap(image, next, framing);
        image = next;
        shown = url;
      },
      () => {
        if (version === request) wanted = undefined;
      },
    );
    return pending;
  };
}

function dissolve(previous, next) {
  next.className = previous.className;
  next.alt = previous.alt;
  if (previous.id) {
    next.id = previous.id;
    previous.removeAttribute("id");
  }
  previous.parentElement.querySelector(".outgoing")?.remove();
  if (!previous.hasAttribute("src")) {
    previous.replaceWith(next);
    return;
  }
  previous.before(next);
  previous.classList.add("outgoing");
  previous.addEventListener("animationend", () => previous.remove(), {
    once: true,
  });
}

function makePortrait(name) {
  const slot = document.createElement("div");
  slot.className = "portrait";
  const image = new Image();
  image.alt = name;
  image.className = "hero";
  slot.append(image);
  const show = decodedLayer(image, (old, next, framing) => {
    next.dataset.framing = framing || "legacy-full-body";
    dissolve(old, next);
  });
  return { slot, show, pose: "neutral" };
}

export function createArtwork({ el, game }) {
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
        );
      }),
    );
  };
  let previousStage;
  const render = () => {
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
    const background = backdrop(
      sceneBackground(art, stage) ||
        (previous && sceneBackground(art, previous)),
    );
    const names = stage.cast || [];
    for (const [name, { slot }] of cast) {
      if (!names.includes(name)) {
        slot.remove();
        cast.delete(name);
      }
    }
    names.forEach((name, index) => {
      if (!cast.has(name)) cast.set(name, makePortrait(name));
      const portrait = cast.get(name);
      if (stage !== previousStage) portrait.pose = "neutral";
      if (el.cast.children[index] !== portrait.slot)
        el.cast.insertBefore(portrait.slot, el.cast.children[index] || null);
    });
    previousStage = stage;
    return Promise.all([background, expression()]);
  };
  return { expression, render };
}
