#!/usr/bin/env bash
set -euo pipefail

# Finds real native toolchains, so that the server's symbolication tests run instead of being skipped.
# dSYMs: the newest llvm-symbolizer of the runner, because installing another took up to 98 seconds.
# `ls` fails the job if the runner stops including it.
symbolizers=$(ls /usr/bin/llvm-symbolizer-*)
echo "PULSO_SYMBOLIZER=$(sort -V <<< "$symbolizers" | tail -1)" >> "$GITHUB_ENV"
# Android: the official R8 release jar from Google's Maven repository, pinned by checksum.
curl -fsSL -o "$RUNNER_TEMP/r8.jar" https://dl.google.com/dl/android/maven2/com/android/tools/r8/9.6.3/r8-9.6.3.jar
echo "1b6a1ae2e088c7821256c71e1e5df7b0d0b1e4ed397bede779bfe116754895ac  $RUNNER_TEMP/r8.jar" | sha256sum -c -
echo "PULSO_R8_JAR=$RUNNER_TEMP/r8.jar" >> "$GITHUB_ENV"
