/**
 * @param {string[]} visible
 * @param {string[]} roster
 * @param {{cast?: unknown, speaker?: unknown}} card
 * @returns {string[]}
 */
export function castAfterCard(visible, roster, card) {
  if (Array.isArray(card.cast))
    return card.cast.filter((name) => typeof name === "string");
  if (
    typeof card.speaker === "string" &&
    roster.includes(card.speaker) &&
    !visible.includes(card.speaker)
  )
    return [...visible, card.speaker];
  return visible;
}

export function revealCardCast(game, data) {
  game.visibleCast = castAfterCard(
    game.visibleCast ?? [],
    game.stage?.cast ?? [],
    data,
  );
}
