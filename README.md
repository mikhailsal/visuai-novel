# visuai-novel

Play a Russian-language visual novel written one scene at a time. In the included setting, you are a new mechanic on the night shift at a provincial tram depot. You can also enter your own world notes on the start screen. Each story has its own hidden history and ends after a fixed number of turns (40 by default).

![A night scene in the depot with generated portraits of the tram driver and watchman](docs/depot-scene.webp)

## Run

Use Node.js 24.22.0 or later and an authenticated Antigravity CLI (`agy`) with access to `gemini-4-carbon-low`. To generate illustrations, sign in to the Codex CLI (`codex`) with image generation available. The server runs both CLIs locally. World notes and story text go to the writer; visual descriptions and reference pictures go to the illustrator.

```sh
npm ci
npm start
```

Open the loopback URL printed in your terminal. Choose **Начать игру** to prepare the world, cast and opening. The narrator writes while the illustrator draws. If the illustrator is unavailable, you can still read. When a scene changes, the previous illustration stays visible until the next one is ready. The illustrator retries failed batches after 30 and 60 seconds. After three consecutive failed batches it pauses. A visible portrait then offers **Попробовать ещё раз** to retry that character. Restarting the server resumes the full illustration queue. In a scene, click the dialogue panel or press **Space** to read. The final line reveals the suggested actions and custom reply together. A choice plays its saved reaction while the next scene is being written. Once a scene opens, all its dialogue is ready to read. The illustrator can start a portrait at the first mention of a character. Each new dialogue card records who is visible, including silent arrivals and departures. An offscreen voice can speak while the doorway stays empty. A pending portrait shows its status from the card where the character appears. For older scenes without these cues, the player reveals cast members as they speak. Music and sound controls are in the scene.

While the narrator writes, the player shows elapsed time and compares it with the average for up to ten recent scenes in the same save. The clock runs from the accepted answer until the scene is ready, including time spent reading its immediate reaction. Reading the previous scene and waiting for illustrations are outside that interval. The first scene and interrupted attempts are excluded from the average. A longer wait gets a separate message, and reopening the page restores the timer.

The soundtrack includes 11 Atlas Loop Lab tracks and three GeoAISsr tracks. The game chooses a loop from the scene’s mood tags and synthesizes the sound effects during playback. See [music credits](src/music/ATTRIBUTION.md).

## Saves and local settings

The engine saves each accepted input, readable lines, facts, promises and your reading position. Reopen the same server address to continue. A completed story reopens at the final line you read or at its outcome. After the ending, choose **Новая история** to enter notes for the next story. The previous game’s files stay in its save directory.

| Setting       | Default                                                        | Purpose                                                                     |
| ------------- | -------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `PORT`        | `3000`                                                         | Local HTTP port. Use `0` to choose an available port.                       |
| `VN_DATA_DIR` | `$XDG_DATA_HOME/visuai-novel` or `~/.local/share/visuai-novel` | World notes, the current game, SQLite saves, illustrations and timing logs. |
| `VN_ART`      | on                                                             | Set to `off` to play without starting the illustrator.                      |

The active game's `games/<id>/` directory contains `game.sqlite`, its prepared story and `timings.jsonl` once timing measurements arrive. Reusable backgrounds and character portraits live under `worlds/<world-hash>/images/`. These files contain spoilers. Stop the server before copying the entire save directory for a backup.

## Development checks

Install Python 3.10 or later and ShellCheck (the `shellcheck` package on Ubuntu). Set up the Python environment and the Git hook:

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements-dev.txt
npm run hooks:install
npm run check
```

GitHub Actions runs the same `npm run check` command on pushes and pull requests as the local pre-push hook. The command uses tools from `.venv` when available. If you already have a custom pre-push hook, add `npm run check` to it.

The checks cover TypeScript, type-aware ESLint, Prettier, ShellCheck, Ruff, mypy, size limits, and deterministic engine, protocol, audio, HTTP and recorded-playthrough tests. The experiments in `spikes/` are checked statically. Run `npm test` for the build and Node test suite.

## Live playthrough

To exercise your signed-in writer with a fresh save and capture its actual latency, run the command below after building. Use a new directory for each fresh run. The driver runs without illustrations. Its local files include the writer's text, the scene events, the ending and first-line timings.

```sh
npm run build
node scripts/playthrough.mjs /tmp/depot-live 40
```

For the promise-and-witness scenario, pass `12 resume` or `12 rebuild` after the output directory. These runs reopen the story after turn six. The rebuild variant removes the test save’s conversation reference to exercise recovery from SQLite. An optional last argument supplies a directory containing previously prepared `world.json` and `story.json` for comparisons with the same opening.

The [milestone evaluation](docs/milestone-1-evaluation.md) reports the results of the live writer, artwork, browser and audio checks.
