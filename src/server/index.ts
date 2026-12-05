import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { localServer } from "./http.js";
import { Runtime } from "./runtime.js";
import { voiceRoutes } from "./voice.js";
import { VoiceService, voiceSettings } from "../voice/index.js";
import { vertexVoice } from "../voice/vertex.js";

const port = Number(process.env.PORT ?? 3000);
if (!Number.isInteger(port) || port < 0 || port > 65535)
  throw new Error("PORT must be an integer between 0 and 65535.");
const src = resolve(import.meta.dirname, "../../src");
const root = resolve(
  process.env.VN_DATA_DIR ??
    join(
      process.env.XDG_DATA_HOME ?? join(homedir(), ".local/share"),
      "visuai-novel",
    ),
);
const settings = voiceSettings();
const runtime = new Runtime({
  src,
  root,
  art: process.env.VN_ART !== "off",
  speech: Boolean(settings),
});
const voiceAbort = new AbortController();
const voice =
  settings &&
  new VoiceService(
    root,
    settings,
    vertexVoice(settings.project, voiceAbort.signal),
  );
const server = localServer(runtime, src, voice && voiceRoutes(voice, runtime));
server.once("error", (error) => {
  console.error(error.message);
  void stop();
  process.exitCode = 1;
});
server.listen(port, "127.0.0.1", () => {
  const address = server.address();
  if (address && typeof address === "object")
    console.log(
      `Server is running at http://127.0.0.1:${String(address.port)}/`,
    );
});

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  server.close();
  server.closeAllConnections();
  voiceAbort.abort();
  await voice?.waitForIdle();
  await runtime.stop();
}
process.once("SIGTERM", () => {
  void stop();
});
process.once("SIGINT", () => {
  void stop();
});
