#!/bin/sh
set -eu

root=$(git rev-parse --show-toplevel)
cd "$root"
hook_dir=$(git rev-parse --path-format=absolute --git-path hooks)
source_hook="$root/.githooks/pre-push"
target_hook="$hook_dir/pre-push"

if [ "$target_hook" = "$source_hook" ] ||
   { [ -L "$target_hook" ] && [ "$(readlink "$target_hook")" = "$source_hook" ]; }; then
  exit 0
fi
if [ -e "$target_hook" ] || [ -L "$target_hook" ]; then
  echo "An existing pre-push hook is installed at $target_hook. It was preserved." >&2
  exit 1
fi
if git config --get core.hooksPath >/dev/null; then
  echo "A custom core.hooksPath is active. Chain .githooks/pre-push from its pre-push hook." >&2
  exit 1
fi

mkdir -p "$hook_dir"
ln -s "$source_hook" "$target_hook"
