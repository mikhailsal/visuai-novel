#!/bin/sh
set -eu

# Use the development environment if it is available.
if [ -d .venv/bin ]; then
  PATH="$PWD/.venv/bin:$PATH"
  export PATH
fi

npm run check:types
npm run check:lint
npm run check:format
npm run check:spikes
npm run check:size
npm test
