#!/bin/sh
# Builds the macOS unlock helper (universal binary). Does nothing on other systems.
set -e
[ "$(uname)" = "Darwin" ] || exit 0
cd "$(dirname "$0")/.."
out=build/native/mac-auth
[ -f "$out" ] && [ "$out" -nt native/mac-auth.swift ] && exit 0
mkdir -p build/native
for a in x86_64 arm64; do swiftc -O -target "$a-apple-macos11" native/mac-auth.swift -o "$out-$a"; done
lipo -create "$out-x86_64" "$out-arm64" -output "$out"
rm "$out-x86_64" "$out-arm64"
