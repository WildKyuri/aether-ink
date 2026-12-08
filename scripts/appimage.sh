#!/usr/bin/env bash
set -euo pipefail

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
tool=${APPIMAGETOOL:-appimagetool}
if [[ $(uname -s):$(uname -m) != Linux:x86_64 ]]; then
  printf 'Este empaquetado requiere Linux x86_64.\n' >&2
  exit 1
fi
if ! command -v "$tool" >/dev/null; then
  printf 'Indica appimagetool con APPIMAGETOOL o instálalo en PATH.\n' >&2
  exit 1
fi
if ! command -v rsvg-convert >/dev/null; then
  printf 'Instala rsvg-convert para generar el icono PNG.\n' >&2
  exit 1
fi

version=$(node -p 'require(process.argv[1]).version' "$root/package.json")
electron="$root/node_modules/electron/dist"
expected=$(node -p 'require(process.argv[1]).devDependencies.electron' "$root/package.json")
if [[ ! -x "$electron/electron" || $(<"$electron/version") != "$expected" ]]; then
  printf 'Falta el binario de Electron %s requerido por Aether Ink.\n' "$expected" >&2
  exit 1
fi

release="$root/release/$version"
output="$release/Aether-Ink-$version-linux-x86_64.AppImage"
if [[ -e "$output" ]]; then
  printf 'Ya existe: %s\n' "$output" >&2
  exit 1
fi
mkdir -p "$release"
stage=$(mktemp -d "$release/.appimage.XXXXXX")
trap 'rm -r -- "$stage"' EXIT

appdir="$stage/Aether Ink.AppDir"
mkdir -p "$appdir/resources/app"
cp -a "$electron/." "$appdir/"
cp -a "$root/dist" "$root/package.json" "$root/LICENSE" \
  "$root/THIRD-PARTY-NOTICES.md" "$appdir/resources/app/"
install -m 755 "$root/scripts/appimage/AppRun" "$appdir/AppRun"
install -m 644 "$root/scripts/appimage/aether-ink.desktop" "$appdir/aether-ink.desktop"
rsvg-convert "$root/scripts/appimage/aether-ink.svg" -o "$appdir/aether-ink.png"
ln -s aether-ink.png "$appdir/.DirIcon"

ARCH=x86_64 APPIMAGE_EXTRACT_AND_RUN=1 "$tool" --no-appstream "$appdir" "$stage/aether-ink.AppImage"
ln -- "$stage/aether-ink.AppImage" "$output"
printf '%s\n' "$output"
