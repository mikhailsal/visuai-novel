import catalogue from "./tracks.json" with { type: "json" };
export const tracks = catalogue;
const settingTags = new Set(["дождь", "ночь", "спокойствие"]);

export function selectTrack(labels, catalogue = tracks) {
  if (labels.includes("тишина")) return null;
  const candidates = catalogue
    .map((track, order) => {
      const matches = labels.filter((label) => track.moods.includes(label));
      const score = matches.reduce(
        (total, label) => total + (track.weights?.[label] ?? 0),
        0,
      );
      const specific = matches.some((label) => !settingTags.has(label));
      return { track, order, hits: matches.length, score, specific };
    })
    .filter(({ hits }) => hits > 0);
  candidates.sort(
    (left, right) =>
      Number(right.specific) - Number(left.specific) ||
      right.score - left.score ||
      right.hits - left.hits ||
      left.order - right.order,
  );
  return candidates[0]?.track ?? undefined;
}
