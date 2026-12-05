# Project conventions

- Use Node.js 24.22.0. Install the Git pre-push hook with `npm run hooks:install`. It checks the pushed diff for whitespace errors and conflict markers.
- Source files may contain up to 500 lines, test files up to 1,000, and functions up to 80. The limits and measured exceptions are in `scripts/size-exceptions.json`. Lower the recorded size when an exception shrinks. Increasing a limit or exception requires the author's approval.
- Individual checks are `npm run check:types`, `npm run check:lint`, `npm run check:format`, `npm run check:spikes`, `npm run check:size`, and `npm test`. Activate `.venv` before running individual Python-based checks. See the README for setup.
- GitHub Actions runs `npm run check` on pushes and pull requests. During shipping and landing, use the successful run for the exact head. Run targeted checks locally as needed. Live Antigravity and Codex benchmarks run separately.
