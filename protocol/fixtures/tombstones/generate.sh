#!/usr/bin/env bash
# Captures real Android tombstones for the Android SDK tests. Needs the Android NDK and a running emulator
# or device where `adb root` works (a google_apis system image, arm64). segv.c crashes inside the server's
# fixture library apps/server/test/fixtures/native/elf/libcheckout.so, so its frames carry that library's
# build ID and the offsets the server tests resolve. abort.c aborts with a message.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
lib="$here/../../../apps/server/test/fixtures/native/elf/libcheckout.so"
ndk=${ANDROID_NDK_HOME:-$(ls -d "${ANDROID_HOME:-$HOME/Library/Android/sdk}"/ndk/* | sort -V | tail -1)}
cc=$(echo "$ndk"/toolchains/llvm/prebuilt/*/bin/aarch64-linux-android24-clang)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
"$cc" -O1 "$here/segv.c" -o "$work/checkout-crash"
"$cc" -g -O1 -Wl,--build-id=sha1 "$here/abort.c" -o "$work/checkout-abort"
adb root >/dev/null && adb wait-for-device
adb push "$lib" "$work/checkout-crash" "$work/checkout-abort" /data/local/tmp/ >/dev/null
adb shell 'chmod 755 /data/local/tmp/checkout-*; rm -f /data/tombstones/*'
adb shell /data/local/tmp/checkout-crash || true
sleep 2
adb pull /data/tombstones/tombstone_00.pb "$here/segv.pb"
adb shell /data/local/tmp/checkout-abort || true
sleep 2
adb pull /data/tombstones/tombstone_01.pb "$here/abort.pb"
