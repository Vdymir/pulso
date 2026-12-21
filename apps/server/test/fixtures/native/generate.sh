#!/usr/bin/env bash
# Rebuilds the native symbolication fixtures with the real toolchains (macOS with Xcode, JDK 17, the
# Android SDK command-line tools and the Android NDK). Paths are mapped to /src so no build machine path
# ends up in them. After running it, update the UUIDs, build ID and offsets in apps/server/test/native.test.ts.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
tools=${ANDROID_HOME:-$HOME/Library/Android/sdk}/cmdline-tools/latest/bin
jdk=${JAVA_HOME:?Set JAVA_HOME to a JDK 17}
ndk=${ANDROID_NDK_HOME:-$(ls -d "${ANDROID_HOME:-$HOME/Library/Android/sdk}"/ndk/* | sort -V | tail -1)}
llvm=$(echo "$ndk"/toolchains/llvm/prebuilt/*/bin)

# Android: compile, shrink with R8, run, and keep the mapping and the obfuscated trace.
javac -g -d "$work/classes" "$here"/r8/src/dev/pulso/sample/*.java
(cd "$work/classes" && jar cf ../in.jar .)
"$tools/r8" --release --classfile --output "$work/out.jar" --pg-conf "$here/r8/rules.pro" \
  --pg-map-output "$here/r8/mapping.txt" --lib "$jdk" "$work/in.jar"
java -cp "$work/out.jar" dev.pulso.sample.Main 2>"$here/r8/trace.txt"

# Apple: a universal binary and its dSYM. The program prints its own frame offsets from the image base.
cp "$here/apple/checkout.c" "$work/"
cd "$work"
for arch in arm64 x86_64; do
  clang -g -O0 -arch "$arch" -fdebug-prefix-map="$work=/src" -c checkout.c -o "checkout-$arch.o"
  clang -arch "$arch" "checkout-$arch.o" -o "Checkout-$arch"
done
lipo -create Checkout-arm64 Checkout-x86_64 -output Checkout
dsymutil Checkout -o Checkout.dSYM
cp Checkout.dSYM/Contents/Resources/DWARF/Checkout "$here/apple/Checkout.dwarf"
dwarfdump --uuid Checkout.dSYM
arch -arm64 ./Checkout | sed "s|$work/||"

# NDK: an arm64 library with debug info and its stripped copy, standing in for an app's native library and a
# Flutter .symbols file. Hidden visibility makes the calls direct, so each frame's return address is in the
# caller. The disassembly gives the offset of each call for the test's frames.
cp "$here/elf/checkout.c" "$work/"
"$llvm/aarch64-linux-android24-clang" -g -O0 -fPIC -shared -fvisibility=hidden -Wl,--build-id=sha1 \
  -fdebug-prefix-map="$work=/src" checkout.c -o "$here/elf/libcheckout.so"
"$llvm/llvm-objcopy" --strip-debug "$here/elf/libcheckout.so" "$here/elf/libcheckout-stripped.so"
"$llvm/llvm-readelf" --notes "$here/elf/libcheckout.so" | grep "Build ID"
"$llvm/llvm-objdump" -d --no-show-raw-insn "$here/elf/libcheckout.so" | grep -E "<(charge|pay|checkout)>:|\b(ldr|bl)\b"
