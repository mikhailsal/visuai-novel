#!/bin/sh
set -eu

# A pre-push hook also works when the Python environment is not activated.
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
