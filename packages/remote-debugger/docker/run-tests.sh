#!/bin/bash
# Runs the unit tests in Linux, as CI does, on a clean copy of the repository.
#   docker/run-tests.sh                                       # the whole suite
#   docker/run-tests.sh 'node --test build/test/unit/atoms.spec.js'  # another command, run in the package
# Works with Colima: export DOCKER_HOST=unix://$HOME/.colima/default/docker.sock
set -euo pipefail

package="$(cd "$(dirname "$0")/.." && pwd)"
root="$(cd "$package/../.." && pwd)"
# the image with the browsers of the installed Playwright
version="$(cd "$package" && node -p 'require("playwright-core/package.json").version')"

docker run --rm --init --ipc=host \
  -v "$root":/src:ro \
  -v appium-ios-npm-cache:/root/.npm \
  -e TEST_COMMAND="${*:-npm test}" \
  "mcr.microsoft.com/playwright:v$version-noble" bash -c '
  set -euo pipefail
  mkdir /work && cd /work
  # tar exits with 1 for files that changed while reading, which is harmless here
  { tar -C /src --exclude=node_modules --exclude=build --exclude=.git --exclude="*.tsbuildinfo" -cf - . || [ $? -eq 1 ]; } |
    tar -xf -
  # install scripts build native addons which these tests do not need
  npm ci --ignore-scripts --no-audit --no-fund
  npm run build --workspace packages/remote-debugger
  cd packages/remote-debugger
  eval "$TEST_COMMAND"
'
