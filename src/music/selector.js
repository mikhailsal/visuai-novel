import catalogue from "./tracks.json" with { type: "json" };
export const tracks = catalogue;

export function selectTrack(labels, catalogue = tracks) {
  if (labels[0] === "тишина") return null;
  const candidates = catalogue
    .map((track, order) => ({
      track,
      order,
      hits: labels.filter((label) => track.moods.includes(label)).length,
      first: labels.findIndex((label) => track.moods.includes(label)),
    }))
    .filter(({ hits }) => hits > 0);
  candidates.sort(
    (left, right) =>
      right.hits - left.hits ||
      left.first - right.first ||
      left.order - right.order,
  );
  return candidates[0]?.track ?? undefined;
}
