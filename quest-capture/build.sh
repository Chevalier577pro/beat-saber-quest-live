#!/usr/bin/env bash
# Construit l'APK Beat Saber Live avec le SDK Android installé par la CI.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
output="${1:-$here/build/BeatSaberLive-Capture.apk}"
sdk="${ANDROID_HOME:?ANDROID_HOME doit pointer vers le SDK Android}"
android="$sdk/platforms/android-36/android.jar"
tools="$sdk/build-tools/36.0.0"
work="$here/build"
classes="$work/classes"
dex="$work/dex"

rm -rf "$classes" "$dex"
mkdir -p "$work" "$classes" "$dex"

mapfile -t sources < <(find "$here/src" -name '*.java' -print)
javac --release 8 -classpath "$android" -d "$classes" "${sources[@]}"

mapfile -t compiled < <(find "$classes" -name '*.class' -print)
"$tools/d8" --lib "$android" --min-api 29 --output "$dex" "${compiled[@]}"

unsigned="$work/capture-unsigned.apk"
aligned="$work/capture-aligned.apk"
"$tools/aapt2" link --manifest "$here/AndroidManifest.xml" -I "$android" -o "$unsigned"
jar --update --file "$unsigned" -C "$dex" classes.dex
"$tools/zipalign" -f -p 4 "$unsigned" "$aligned"

keystore="${HOME}/.android/debug.keystore"
mkdir -p "$(dirname "$keystore")"
if [[ ! -f "$keystore" ]]; then
    keytool -genkeypair -keystore "$keystore" -alias androiddebugkey -keyalg RSA \
        -keysize 2048 -validity 10000 -dname 'CN=Android Debug,O=Android,C=US' \
        -storepass android -keypass android
fi
"$tools/apksigner" sign --ks "$keystore" --ks-key-alias androiddebugkey \
    --ks-pass pass:android --key-pass pass:android --v4-signing-enabled false \
    --out "$output" "$aligned"
"$tools/apksigner" verify "$output"
ls -l "$output"
