#!/usr/bin/env bash
unset CDPATH
root="$(cd "$(dirname "$0")/.." && pwd -P)"
if [ "$1" = rust ]; then
  shift
  cd "$root" || exit 1
  npm run test:rust -- "$@"
  exit
fi
if [ "$1" = --all ]; then
  cd "$root" || exit 1
  npm test && node scripts/build-test-app.js && npx playwright test --config playwright.real-input.config.js
  exit
fi
args=()
for arg in "$@"; do
  if [ "${arg#-}" = "$arg" ]; then
    if [ -d "$arg" ]; then
      arg="$(cd "$arg" && pwd -P)"
    elif [ -d "$(dirname "$arg")" ]; then
      arg="$(cd "$(dirname "$arg")" && pwd -P)/$(basename "$arg")"
    fi
    arg="${arg#"$root"/}"
  fi
  args+=("$arg")
done
cd "$root" || exit 1
if [ ${#args[@]} -eq 0 ]; then
  npm test
elif [[ "${args[0]}" == *.test.js ]]; then
  node --test "${args[@]}"
else
  npm run test:integration -- "${args[@]}"
fi
