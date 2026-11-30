/* global window */

const LOCAL_API_TIMEOUT = 10_000;

export function api(path, options = {}) {
  const controller = new AbortController();
  const timer = window.setTimeout(
    () => controller.abort(new Error("Сервер не ответил за 10 секунд.")),
    LOCAL_API_TIMEOUT,
  );
  return fetch(path, {
    headers: { "Content-Type": "application/json" },
    signal: controller.signal,
    ...options,
  })
    .then(async (response) => {
      if (!response.ok) {
        const failure = await response.json().catch(() => null);
        const error = new Error(failure?.error || "Сервер не принял действие.");
        error.status = response.status;
        throw error;
      }
      return response.status === 204 ? null : response.json();
    })
    .finally(() => window.clearTimeout(timer));
}

let requested = 0;
let applied = 0;

// Slow polls can arrive after a newer scene has already been displayed.
export async function readState() {
  const request = ++requested;
  try {
    const state = await api("/api/state");
    if (request < applied) return null;
    applied = request;
    return state;
  } catch (error) {
    if (request < applied) return null;
    applied = request;
    throw error;
  }
}
