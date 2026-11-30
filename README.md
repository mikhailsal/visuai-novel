# visuai-novel

A local visual novel engine for stories written during play. Milestone 0 provides a loopback HTTP server, a Russian-language start page, and the development checks.

## Run

Use Node.js 24.22.0. From the repository root, run:

```sh
npm ci
npm start
```

Open the address printed by the server (by default `http://127.0.0.1:3000/`). Set `PORT` to choose a different port, or use `PORT=0` to choose an available port. Press Ctrl+C to stop the server.

## Development checks

Install Python 3.10 or later and ShellCheck (the `shellcheck` package on Ubuntu). Set up the Python environment and the Git hook:

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements-dev.txt
npm run hooks:install
npm run check
```

GitHub Actions runs the same `npm run check` command on pushes and pull requests as the local pre-push hook. The command uses tools from `.venv` when available. If you already have a custom pre-push hook, add `npm run check` to it.

The checks cover TypeScript, type-aware ESLint, Prettier, ShellCheck, Ruff, mypy, size limits, and the built server's HTTP behavior. The experiments in `spikes/` are checked statically. Run `npm test` for the build and server test alone.
