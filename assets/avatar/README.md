# Archived live avatar (live.6–live.8)

Since **live.9**, the live uses the player’s built-in Beat Saber avatar through
BeatAvatarSDK, as Replay does. This historical model and converter are retained
for reproducing older releases; they are no longer loaded or shipped by the QMOD.

`Casual_Hoodie.gltf` is the downloaded **Casual Hoodie** human character by
**Quaternius**, from Ultimate Modular Men (February 2022), licensed **CC0 1.0**.
The original license is preserved in `LICENSE.txt`.

- Creator and pack: https://quaternius.com/packs/ultimatemodularcharacters.html
- Official download folder: https://drive.google.com/drive/folders/1qpSIycVWTwhKMgyA_bEFHPh1CfBBBa09
- Source file ID: `1em1So1xwwQNfHJYMvzKcXkZllvtxpKP5`

`python scripts/convert_live_avatar.py` converts its mesh, skin weights, solid
material colors and inverse bind matrices to `live-avatar.bin`. Coordinates and
triangle winding are converted for Unity, and color is baked for an unlit shader.
The model's original animations are not used: head and arm bones follow the
headset and controllers. Lower-body movement is estimated without body trackers.

The QMOD copies the converted model to the mod's data directory. Replacing that
file with another model converted to the same rig format allows a later avatar
change without recompiling the native mod.
