#!/usr/bin/env bash
set -euo pipefail

# Swift has no workspace dependencies. Prepare the reference SDK while SwiftPM builds and runs the tests.
# Other platforms supply captures from their preceding build steps.
if (( $# )); then
  "$@" &
  tests=$!
fi
bun install --frozen-lockfile --filter @vdymirlabs/pulso --filter @vdymirlabs/pulso-server
bun run --filter @vdymirlabs/pulso build
if (( $# )); then wait "$tests"; fi
bun protocol/conformance/check.mjs "$PULSO_CAPTURE"
bun protocol/conformance/parity.mjs "$PULSO_CAPTURE.parity"
