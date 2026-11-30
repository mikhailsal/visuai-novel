import catalogue from "./tracks.json" with { type: "json" };
export const tracks = catalogue;

export function selectTrack(labels, catalogue = tracks) {
  if (labels.includes("тишина")) return null;
  const candidates = catalogue
    .map((track, order) => ({
      track,
      order,
      hits: labels.filter((label) => track.moods.includes(label)).length,
      score: labels.reduce(
        (total, label) => total + (track.weights?.[label] ?? 0),
        0,
      ),
    }))
    .filter(({ hits }) => hits > 0);
  candidates.sort(
    (left, right) =>
      right.score - left.score ||
      right.hits - left.hits ||
      left.order - right.order,
  );
  return candidates[0]?.track ?? undefined;
}
