# visuai-novel

Play a Russian-language visual novel written one scene at a time. In the included setting, you are a new mechanic on the night shift at a provincial tram depot. Notes on the start screen add to the depot story by default. Choose **Начать со своего мира** to write a setting from scratch. Each story has its own hidden history and ends after a fixed number of turns (40 by default).

![A night scene in the depot with generated portraits of the tram driver and watchman](docs/depot-scene.webp)

## Run

Use Node.js 24.22.0 or later. The default writer uses AI Proxy 2's OpenAI-compatible API with `anthropic/claude-haiku-5.5`. Haiku uses adaptive reasoning during world and story preparation. The writer disables it when generating scenes to shorten the wait for each continuation. Put your proxy URL and AI Proxy access key in a local `.env` file or set the same variables in your environment. Fill in the empty key field with your AI Proxy access key.

```dotenv
VN_TEXT_BASE_URL=https://your-proxy.example/v1
VN_TEXT_API_KEY=
```

For the default writer, use a proxy access key routed to the OpenRouter account with your BYOK configuration. The API writer sends `User-Agent: visuai`. The proxy and the configured text provider receive the world notes and story context. For a trusted private proxy that only serves HTTP, set `VN_TEXT_ALLOW_HTTP=1`. To generate illustrations, sign in to the Codex CLI (`codex`) with image generation available. The illustrator receives visual descriptions and reference pictures.

To write with Gemini on Google Cloud, point `VN_TEXT_BASE_URL` to an [AI Proxy 2 instance configured for Vertex AI](https://github.com/mikhailsal/ai-proxy2#run-gemini-on-vertex-ai). Set `VN_TEXT_API_KEY` to a key on that proxy with access to the selected model. Keep `VN_TEXT_MODE=api` (the default), add this setting to `.env`, and restart the game server.

```dotenv
VN_TEXT_MODEL=google/gemini-3.5-flash-lite+vertex
```

For Gemini 4 Carbon on the EU endpoint, set `VN_TEXT_MODEL=google/gemini-4-carbon+vertex-eu`. The proxy's `/v1/models` endpoint lists the configured aliases. The proxy manages Google credentials for text generation. In its request inspector, look for `User-Agent: visuai` and the `vertex` or `vertex-eu` route.

```sh
npm ci
npm start
```

To use Antigravity, sign in to `agy` with access to `gemini-4-carbon-low` and run `VN_TEXT_MODE=agy npm start`. You can switch writers by restarting the server with the same save directory. The API writer restores chat history from SQLite and appends each accepted action and completed scene. When the message history reaches its 64 KiB budget, the writer starts a new history with a compact snapshot of the saved story. Matching Haiku requests can reuse the start of the prompt within the default five-minute cache window. See [OpenRouter's prompt caching documentation](https://openrouter.ai/docs/guides/best-practices/prompt-caching#cache-ttl-options).

Open the loopback URL printed in your terminal. Choose **Начать игру** to prepare the world, cast and opening. The narrator writes while the illustrator draws. If the illustrator is unavailable, you can still read. When a scene changes, the previous illustration stays visible until the next one is ready. The illustrator retries failed batches after 30 and 60 seconds. After three consecutive failed batches it pauses. A visible portrait then offers **Попробовать ещё раз** to retry that character. Restarting the server resumes the full illustration queue. In a scene, click the dialogue panel or press **Space** to read. The final line reveals the suggested actions and custom reply together. A choice plays its saved reaction while the next scene is being written. In API mode, a continuation opens with its first complete dialogue card and later cards arrive as they are written. If you catch up, the current card stays visible while the next one is written. Antigravity waits for two complete cards before opening a continuation, then streams the remaining cards. It reuses the saved conversation until its context reaches 80,000 tokens, then rebuilds from the game save. The illustrator can start a portrait at the first mention of a character. Each new dialogue card records who is visible, including silent arrivals and departures. An offscreen voice can speak while the doorway stays empty. A pending portrait shows its status from the card where the character appears. For older scenes without these cues, the player reveals cast members as they speak. Open **Настройки** with the gear to control music, sound effects, and voice acting.

While the narrator writes, the player shows elapsed time and compares it with the average for up to ten recent scenes in the same save. The clock runs from the accepted answer until the scene is ready, including time spent reading its immediate reaction. Reading the previous scene and waiting for illustrations are outside that interval. The first scene and interrupted attempts are excluded from the average. A longer wait gets a separate message, and reopening the page restores the timer.

When you retry an interrupted scene, the game continues the same saved turn. For a large draft, the API writer sends a bounded excerpt of the latest saved events and keeps the full draft in SQLite. The local server rejects complete API request bodies over 512 KiB before sending them to the proxy. If you hit that limit, you can switch to Antigravity and continue the same save.

The soundtrack includes 11 Atlas Loop Lab tracks and three GeoAISsr tracks. The game chooses a loop from the scene’s mood tags and synthesizes the sound effects during playback. See [music credits](src/music/ATTRIBUTION.md).

### Voice acting

Enable billing and the Agent Platform API in your Google Cloud project. On the machine running the game, install `gcloud` and set up Application Default Credentials with `gcloud auth application-default login`. See [Google Cloud’s setup guide](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/start/gcp-auth). Then set `VN_VOICE_PROJECT` to your project ID and restart. Open **Настройки** with the gear and turn on **Озвучка** to hear dialogue. Text appears as soon as its card is ready. Voice playback starts after the browser receives a short buffer of audio and continues while Vertex AI generates the rest. A choice synthesizes only the reaction you select. When a clip is unavailable, the player shows a status and continues to show text.

| Setting               | Default | Purpose                                                                                                                                                                                                                                  |
| --------------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `VN_VOICE_PROJECT`    | unset   | Google Cloud project for Vertex AI. Setting a project enables the voice controls.                                                                                                                                                        |
| `VN_VOICE_NARRATOR`   | `flash` | Set `lite` for Flash-Lite narration or `off` for silent narration. Characters always use Gemini 3.8 Flash TTS.                                                                                                                           |
| `VN_VOICE_BUDGET_USD` | `3`     | Total budget for this Google project in this save directory, in USD from `0` to `1000`. The server estimates costs using model token prices before discounts and reserves enough for a maximum-size response before starting a new clip. |

The server sends dialogue and optional delivery cues to Vertex AI. In the save directory, `worlds/<world-hash>/voices/cast.json` maps character names to a Gemini voice. To recast a character, set their entry to a prebuilt voice name, an [Extended Voice Library ID](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/text-to-speech/overview#extended-voice-library), or a saved `voice_…` ID from the configured Google Cloud project.

The server saves completed clips as WAV files in the world's `voices/` directory. The selected voice is part of each clip's cache key. Cached clips can play after reloads, restarts, or reaching the generation budget. The voice controls show estimated generation spend. Your Cloud Billing account records actual charges and credits.

## Saves and local settings

The engine saves each accepted input, readable lines, facts, promises and your reading position. Reopen the same server address to continue. A completed story reopens at the final line you read or at its outcome. After the ending, choose **Новая история** to enter notes for the next story. The previous game’s files stay in its save directory.

| Setting            | Default                                                        | Purpose                                                                     |
| ------------------ | -------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `PORT`             | `3000`                                                         | Local HTTP port. Use `0` to choose an available port.                       |
| `VN_DATA_DIR`      | `$XDG_DATA_HOME/visuai-novel` or `~/.local/share/visuai-novel` | World notes, the current game, SQLite saves, illustrations and timing logs. |
| `VN_ART`           | on                                                             | Set to `off` to play without starting the illustrator.                      |
| `VN_TEXT_MODE`     | `api`                                                          | Use `agy` to write with Antigravity.                                        |
| `VN_TEXT_BASE_URL` | required in API mode                                           | OpenAI-compatible API base URL. AI Proxy 2 uses `/v1`.                      |
| `VN_TEXT_API_KEY`  | required in API mode                                           | AI Proxy access key sent by the local server.                               |
| `VN_TEXT_MODEL`    | `anthropic/claude-haiku-5.5`                                   | Text model ID served by the proxy.                                          |

The active game's `games/<id>/` directory contains `game.sqlite`, its prepared story and `timings.jsonl` once timing measurements arrive. Reusable backgrounds and character portraits live under `worlds/<world-hash>/images/`. These files contain spoilers. Stop the server before copying the entire save directory for a backup.

## Development checks

Install the lightweight Git pre-push hook with `npm run hooks:install`. It checks pushed changes for whitespace errors and conflict markers. If you have a custom hook, chain `.githooks/pre-push` from it.

GitHub Actions runs the full `npm run check` suite on pushes and pull requests. Wait for the check on the current commit before merging. The suite covers TypeScript, type-aware ESLint, Prettier, ShellCheck, Ruff, mypy, size limits, and deterministic engine, protocol, audio, HTTP and recorded-playthrough tests. It checks the experiments in `spikes/` statically.

To reproduce checks locally, install Python 3.10 or later and ShellCheck (the `shellcheck` package on Ubuntu), then set up the development environment.

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements-dev.txt
npm run check
```

The command uses tools from `.venv` when available. Run `npm test` for the build and Node test suite alone.

## Live playthrough

To exercise the configured writer with a fresh save and capture its actual latency, run the command below after building. Use a new directory for each fresh run. The driver runs without illustrations. Its local files include the writer's text, scene events, ending and first-line and full-scene timings.

```sh
npm run build
node --env-file-if-exists=.env scripts/playthrough.mjs /tmp/depot-live 12 resume
```

For the promise-and-witness scenario, pass `12 resume` or `12 rebuild` after the output directory. These runs reopen the story after turn six. The `rebuild` variant removes the native Antigravity conversation reference from the test save to exercise recovery from SQLite. The API writer restores its chat history from SQLite in both variants. An optional last argument supplies a directory containing previously prepared `world.json` and `story.json` for comparisons with the same opening.

The [milestone evaluation](docs/milestone-1-evaluation.md) reports the results of the live writer, artwork, browser and audio checks.
