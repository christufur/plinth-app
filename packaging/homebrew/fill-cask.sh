#!/usr/bin/env bash
# Write version and sha256 into the cask from the two downloaded release DMGs.
# The cask's download URL still holds the OWNER/REPO placeholder until the repository has a name.
#   fill-cask.sh plinth_X.Y.Z_aarch64.dmg plinth_X.Y.Z_x64.dmg
#   fill-cask.sh --self-check
set -euo pipefail

cask="$(cd "$(dirname "$0")" && pwd)/Casks/plinth.rb"

die() { echo "fill-cask: $*" >&2; exit 1; }

sum() { shasum -a 256 "$1" | cut -d' ' -f1; }

fill() { # cask arm.dmg intel.dmg
  local file="$1" arm="$2" intel="$3" version a i
  [ -s "$arm" ] && [ -s "$intel" ] || die "a DMG is missing or empty"
  version="$(basename "$arm" | sed -nE 's/^plinth_([0-9]+\.[0-9]+\.[0-9]+)_aarch64\.dmg$/\1/p')"
  [ -n "$version" ] || die "first file must be plinth_X.Y.Z_aarch64.dmg"
  [ "$(basename "$intel")" = "plinth_${version}_x64.dmg" ] || die "second file must be plinth_${version}_x64.dmg"
  a="$(sum "$arm")"
  i="$(sum "$intel")"
  sed -E \
    -e "s/^(  version )\"[^\"]*\"/\1\"$version\"/" \
    -e "s/^(  sha256 arm:   )\"[0-9a-f]{64}\"/\1\"$a\"/" \
    -e "s/^(         intel: )\"[0-9a-f]{64}\"/\1\"$i\"/" \
    "$file" > "$file.tmp"
  # a changed cask layout must not pass silently
  grep -q "version \"$version\"" "$file.tmp" && grep -q "$a" "$file.tmp" && grep -q "$i" "$file.tmp" \
    || { rm -f "$file.tmp"; die "could not find version and sha256 lines in $file"; }
  mv "$file.tmp" "$file"
  echo "filled $file with $version"
}

self_check() {
  local d
  d="$(mktemp -d)"
  trap "rm -rf '$d'" EXIT
  cp "$cask" "$d/plinth.rb"
  echo arm > "$d/plinth_9.8.7_aarch64.dmg"
  echo intel > "$d/plinth_9.8.7_x64.dmg"
  fill "$d/plinth.rb" "$d/plinth_9.8.7_aarch64.dmg" "$d/plinth_9.8.7_x64.dmg" >/dev/null
  grep -q 'version "9.8.7"' "$d/plinth.rb"
  grep -q "arm:   \"$(sum "$d/plinth_9.8.7_aarch64.dmg")\"" "$d/plinth.rb"
  grep -q "intel: \"$(sum "$d/plinth_9.8.7_x64.dmg")\"" "$d/plinth.rb"
  cp "$d/plinth_9.8.7_x64.dmg" "$d/plinth_1.0.0_x64.dmg"
  if (fill "$d/plinth.rb" "$d/plinth_9.8.7_aarch64.dmg" "$d/plinth_1.0.0_x64.dmg") >/dev/null 2>&1; then
    die "self-check: mixed versions passed"
  fi
  echo "self-check ok"
}

case "${1-}:$#" in
  --self-check:1) self_check ;;
  *:2) fill "$cask" "$1" "$2" ;;
  *) die "usage: fill-cask.sh ARM.dmg INTEL.dmg | --self-check" ;;
esac
