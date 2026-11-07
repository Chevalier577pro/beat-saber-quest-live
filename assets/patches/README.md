# Vivify native-bundle spectator fix

Base: [Vivify v0.15.3](https://github.com/trail-b1az3r/vivify-quest/releases/tag/v0.15.3),
commit `45f919d69a730d374184038d5d5020968a06e109`, Beat Saber 1.40.8.
Upstream is MIT licensed; see `../licenses/Vivify-MIT.txt`.

The patch makes two changes in `src/VivifyAssets.cpp`:

- When a native Android bundle is selected, prepare its Windows bundle's
  single-view shader companion as well. The headset keeps the native bundle.
- If the asynchronous companion finishes after gameplay starts, register map
  prefabs that have already spawned, so they do not stay invisible until replay.

`DiscordRichPresence` prepares Vivify's offscreen-camera markers and adds
`SingleViewCameraShaders` to its spectator camera. The companion is only used
where those markers and the existing Vivify single-view-camera setting allow it.
Maps without a usable Windows shader source still depend on their authors/ports.

To reproduce with Android NDK r28c and CMake/Ninja:

```powershell
git clone --branch v0.15.3 --depth 1 https://github.com/trail-b1az3r/vivify-quest.git Vivify
git -C Vivify apply /absolute/path/to/vivify-native-spectator.patch
cmake -S Vivify -B vivify-build -G Ninja -DCMAKE_ANDROID_NDK=/path/to/android-ndk-r28c -DCMAKE_MAKE_PROGRAM=/path/to/ninja -DCMAKE_BUILD_TYPE=Release
cmake --build vivify-build --parallel 4
llvm-strip --strip-debug -o vivify-build/libVivify-live.so vivify-build/libVivify.so
python scripts/package_vivify_live.py --source /path/to/Vivify-v0.15.3.qmod --library vivify-build/libVivify-live.so --output /path/to/Vivify-v0.15.3-live.1.qmod
```

The original numbered QMOD is used as the packaging base, preserving its
dependencies, file copies and AudioLink bundle. The patched QMOD also includes
the source patch and upstream license.
