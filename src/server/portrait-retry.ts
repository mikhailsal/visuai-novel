import type { Gallery } from "../artist/index.js";
import { castAfterCard } from "../page/cast.js";
import type { PublicEvent } from "../store/index.js";
import { HttpError, type Body } from "./http.js";
import { stageScene } from "./scene-art.js";

type ReaderState = {
  gameId: string;
  turn: number;
  events: PublicEvent[];
  cursor: { index: number } | null;
  previousStage?: PublicEvent | undefined;
  previousCast?: string[];
};

export function retryVisiblePortrait(
  state: ReaderState,
  request: Body,
  gallery: Pick<Gallery, "retryPortrait">,
) {
  const { hero, cardId } = request;
  if (typeof hero !== "string" || !Number.isSafeInteger(cardId))
    throw new HttpError(400, "Не указан портрет или карточка.");
  const cards = state.events.filter(({ data }) =>
    ["line", "reaction", "end"].includes(String(data.kind)),
  );
  // The click may reach the server before the cursor for the newly opened card.
  const index = state.cursor?.index ?? 0;
  const card = cards
    .slice(index, index + 2)
    .find((event) => event.id === cardId);
  if (request.gameId !== state.gameId || request.turn !== state.turn || !card)
    throw new HttpError(409, "Эта карточка уже закрыта.");

  let cast;
  if (card.data.kind === "reaction") {
    const roster = state.previousStage?.data.cast;
    const names = Array.isArray(roster)
      ? roster.filter((name): name is string => typeof name === "string")
      : [];
    cast = state.previousCast ?? [];
    for (const event of cards) {
      if (event.id > card.id) break;
      if (event.data.kind === "reaction")
        cast = castAfterCard(cast, names, event.data);
    }
  } else {
    cast = stageScene(state.events, card.id)?.cast ?? [];
  }
  if (!cast.includes(hero) || !gallery.retryPortrait(hero))
    throw new HttpError(409, "Этот портрет сейчас нельзя заказать повторно.");
  return { ok: true };
}
