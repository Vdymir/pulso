#!/usr/bin/env bash
# Rebuilds the native symbolication fixtures with the real toolchains (macOS with Xcode, JDK 17 and the
# Android SDK command-line tools). Paths are mapped to /src so no build machine path ends up in them.
# After running it, update the UUIDs and offsets in apps/server/test/native.test.ts.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
tools=${ANDROID_HOME:-$HOME/Library/Android/sdk}/cmdline-tools/latest/bin
jdk=${JAVA_HOME:?Set JAVA_HOME to a JDK 17}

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
