#!/usr/bin/env bash
# Builds the files of a release into release/: the audited npm packages, the native sources and the Compose files.
set -euo pipefail
bun run --filter @vdymirlabs/pulso build
bun .github/ci/release.mjs pack release
git archive -o release/platform-sources.zip HEAD sdks protocol examples
cp docker-compose.yml compose.secrets.yml release/
