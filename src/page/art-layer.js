/* global Image, createImageBitmap, document */

async function decodeImage(url, signal) {
  const image = new Image();
  const abort = () => image.removeAttribute("src");
  signal.addEventListener("abort", abort, { once: true });
  try {
    image.src = url;
    await image.decode();
    return image;
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

async function decodeFrame(url, signal) {
  const canvas = document.createElement("canvas");
  // Static illustrations do not need an accelerated canvas backing store.
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context || typeof createImageBitmap !== "function")
    return decodeImage(url, signal);

  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error("Illustration unavailable");
  const blob = await response.blob();
  try {
    const bitmap = await createImageBitmap(blob);
    try {
      if (signal.aborted) return;
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      context.drawImage(bitmap, 0, 0);
      if (!context.isContextLost?.()) return canvas;
    } finally {
      bitmap.close();
    }
  } catch {
    if (signal.aborted) return;
    // Some browsers can display an image that their bitmap decoder rejects.
  }
  discardFrame(canvas);
  return decodeImage(url, signal);
}

export function discardFrame(frame) {
  frame?.remove();
  if (frame?.localName === "canvas") {
    frame.width = 0;
    frame.height = 0;
  }
}

export function decodedLayer(placeholder, swap, failed, decode = decodeFrame) {
  let frame = placeholder;
  let pending, wanted, shown, controller;
  function cancel() {
    controller?.abort();
    controller = undefined;
    pending = undefined;
    wanted = undefined;
  }
  function show(url, framing) {
    if (url === wanted) return pending;
    cancel();
    wanted = url;
    if (!url || url === shown) return;
    const request = new AbortController();
    controller = request;
    pending = decode(url, request.signal).then(
      (next) => {
        if (request.signal.aborted || swap(frame, next, framing) === false) {
          if (controller === request) cancel();
          discardFrame(next);
          return;
        }
        frame = next;
        shown = url;
      },
      () => {
        if (request.signal.aborted) return;
        wanted = undefined;
        failed?.();
      },
    );
    return pending;
  }
  function reset() {
    cancel();
    shown = undefined;
    if (frame === placeholder) return;
    discardFrame(frame.parentElement?.querySelector(":scope > .outgoing"));
    placeholder.id = frame.id;
    frame.replaceWith(placeholder);
    discardFrame(frame);
    frame = placeholder;
  }
  return { show, cancel, reset };
}

export function dissolve(previous, next) {
  next.className = previous.className;
  next.classList.add("painted");
  const caption = previous.getAttribute("aria-label") || previous.alt;
  if (next.localName === "img") next.alt = caption || "";
  else if (caption) {
    next.setAttribute("role", "img");
    next.setAttribute("aria-label", caption);
  } else next.setAttribute("aria-hidden", "true");
  if (previous.id) {
    next.id = previous.id;
    previous.removeAttribute("id");
  }
  discardFrame(previous.parentElement.querySelector(":scope > .outgoing"));
  previous.before(next);
  if (!previous.classList.contains("painted") || previous.closest("[hidden]")) {
    discardFrame(previous);
    return;
  }
  previous.classList.add("outgoing");
  previous.setAttribute("aria-hidden", "true");
  const discard = () => discardFrame(previous);
  previous.addEventListener("animationend", discard, { once: true });
  previous.addEventListener("animationcancel", discard, { once: true });
}
