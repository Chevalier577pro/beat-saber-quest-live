const phases = new Set([
  "MainMenu",
  "LevelSelect",
  "MissionSelect",
  "Playing",
  "MultiplayerPlaying",
  "Spectating",
  "Paused",
  "Cleared",
  "Failed",
  "Lobby",
  "Hidden",
]);
const text = (value, length = 512) =>
  typeof value === "string" ? value.slice(0, length) : undefined;
const integer = (value) =>
  Number.isSafeInteger(value) && value >= 0 && value <= 2_147_483_647;
function image(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      url.href.length < 2048
      ? url.href
      : undefined;
  } catch {
    return undefined;
  }
}

// Publish only the display fields of the Discord activity. Lobby join secrets,
// party identifiers, account data and arbitrary sender fields never leave here.
export function publicActivity(value) {
  if (
    !value ||
    value.schema !== 1 ||
    !phases.has(value.phase) ||
    !value.activity ||
    typeof value.activity !== "object" ||
    !Number.isSafeInteger(value.sequence) ||
    value.sequence < 0
  )
    return null;
  const source = value.activity;
  const activity = { name: "Beat Saber" };
  for (const key of ["details", "state"])
    if (text(source[key])) activity[key] = text(source[key]);
  const timestamps = source.timestamps;
  if (
    timestamps &&
    integer(timestamps.start) &&
    integer(timestamps.end) &&
    timestamps.end > timestamps.start
  ) {
    activity.timestamps = { start: timestamps.start, end: timestamps.end };
  }
  if (source.assets && typeof source.assets === "object") {
    const assets = {};
    for (const key of ["large_image", "small_image"])
      if (image(source.assets[key])) assets[key] = image(source.assets[key]);
    for (const key of ["large_text", "small_text"])
      if (text(source.assets[key], 128))
        assets[key] = text(source.assets[key], 128);
    if (Object.keys(assets).length) activity.assets = assets;
  }
  const size = source.party?.size;
  if (
    Array.isArray(size) &&
    size.length === 2 &&
    size.every(integer) &&
    size[0] <= size[1]
  )
    activity.party = { size };
  const song = {};
  if (value.song && typeof value.song === "object") {
    for (const key of ["title", "author", "difficulty"])
      if (text(value.song[key], 160)) song[key] = text(value.song[key], 160);
    if (Array.isArray(value.song.mappers))
      song.mappers = [
        ...new Set(
          value.song.mappers
            .filter((x) => typeof x === "string")
            .slice(0, 12)
            .map((x) => x.slice(0, 80)),
        ),
      ].sort();
  }
  const metrics = {};
  if (value.metrics && typeof value.metrics === "object") {
    for (const key of [
      "score",
      "combo",
      "notesMissed",
      "notesBadCut",
      "bombsHit",
    ])
      if (integer(value.metrics[key])) metrics[key] = value.metrics[key];
  }
  return {
    schema: 1,
    sequence: value.sequence,
    phase: value.phase,
    activity,
    song,
    metrics,
  };
}
