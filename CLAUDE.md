# Project conventions

- Use Node.js 24.22.0. Run all checks with `npm run check`. Install the local pre-push hook with `npm run hooks:install`.
- Source files may contain up to 500 lines, test files up to 1,000, and functions up to 80. The limits and measured exceptions are in `scripts/size-exceptions.json`. Lower the recorded size when an exception shrinks. Increasing a limit or exception requires the author's approval.
- Individual checks are `npm run check:types`, `npm run check:lint`, `npm run check:format`, `npm run check:spikes`, `npm run check:size`, and `npm test`. Activate `.venv` before running individual Python-based checks. See the README for setup.
- CI and pre-push run the same checks. Live Antigravity and Codex benchmarks run separately.
