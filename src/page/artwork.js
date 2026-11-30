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
  let wanted, shown;
  return (url, framing) => {
    if (url === wanted) return;
    wanted = url;
    if (!url || shown === url) return;
    const next = new Image();
    next.src = url;
    void next.decode().then(
      () => {
        if (wanted !== url) return;
        swap(image, url, framing);
        shown = url;
      },
      () => {
        if (wanted === url) wanted = undefined;
      },
    );
  };
}

function showBackdrop(image, url) {
  if (image.hasAttribute("src")) {
    const outgoing = image.cloneNode();
    outgoing.removeAttribute("id");
    outgoing.classList.add("outgoing");
    image.after(outgoing);
    outgoing.addEventListener("animationend", () => outgoing.remove(), {
      once: true,
    });
  }
  image.src = url;
}

function makePortrait(name) {
  const slot = document.createElement("div");
  slot.className = "portrait";
  const image = new Image();
  image.alt = name;
  image.className = "hero";
  slot.append(image);
  const show = decodedLayer(image, (element, url, framing) => {
    element.dataset.framing = framing || "legacy-full-body";
    element.src = url;
  });
  return { slot, show, pose: "neutral" };
}

export function createArtwork({ el, game }) {
  const backdrop = decodedLayer(el.backdrop, showBackdrop);
  const cast = new Map();
  const expression = () => {
    const line = game.current?.data;
    const speaker = cast.get(line?.speaker);
    if (speaker && line.expression) speaker.pose = line.expression;
    const art = game.state?.art;
    for (const [name, portrait] of cast) {
      const variants = art?.heroes?.[name];
      const pose = variants?.[portrait.pose] ? portrait.pose : "neutral";
      portrait.show(variants?.[pose], art?.heroFraming?.[name]?.[pose]);
    }
  };
  let previousStage;
  const render = () => {
    const stage = game.stage;
    if (!stage) return;
    const art = game.state?.art;
    const name =
      art?.places?.[stage.background] ||
      stage.background ||
      "Неизвестное место";
    el.location.textContent = [name, times[stage.time]]
      .filter(Boolean)
      .join(". ");
    backdrop(sceneBackground(art, stage));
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
    expression();
  };
  return { expression, render };
}
