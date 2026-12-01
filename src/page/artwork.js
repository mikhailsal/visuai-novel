/* global Image, document, matchMedia */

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

// Decode off-screen. A later stage can supersede this request while it loads.
export function decodedLayer(image, swap, failed) {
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
        if (version === request) {
          wanted = undefined;
          failed?.();
        }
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
  const load = decodedLayer(
    image,
    (old, next, framing) => {
      if (!isVisible()) return;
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
    return load(url, framing);
  };
  return { slot, show, pose: "neutral" };
}

function arrangeCast(container, cast, names, createPortrait = makePortrait) {
  const animate =
    container.offsetWidth > 0 &&
    !matchMedia("(prefers-reduced-motion: reduce)").matches;
  const bounds = new Map();
  for (const [name, { slot }] of cast) {
    const rect = animate && slot.getBoundingClientRect();
    if (names.includes(name)) {
      if (rect) bounds.set(name, rect);
      continue;
    }
    cast.delete(name);
    slot.querySelector(".portrait-status").hidden = true;
    if (!rect) {
      slot.remove();
      continue;
    }
    // Take the departing figure out of the cast layout before moving its neighbours.
    slot.classList.add("departing");
    slot.style.left = rect.left - container.getBoundingClientRect().left + "px";
    slot.style.width = rect.width + "px";
    container.after(slot);
    slot
      .animate([{ opacity: 1 }, { opacity: 0 }], {
        duration: 240,
        fill: "forwards",
      })
      .finished.then(() => slot.remove());
  }
  names.forEach((name, index) => {
    for (const departing of container.parentElement?.querySelectorAll(
      ".portrait.departing",
    ) || [])
      if (departing.dataset.castName === name) departing.remove();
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
  cast.clear();
  container.replaceChildren();
  container.parentElement
    ?.querySelectorAll(".portrait.departing")
    .forEach((portrait) => portrait.remove());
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
  return { render };
}
