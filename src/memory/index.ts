export type RebuildPromise = {
  id: string;
  who: string;
  to: string;
  what: string;
  witnesses?: string[];
};
export type RebuildFact = {
  text: string;
  witnesses?: string[];
  knownBy?: string[];
  relevant?: boolean;
  secret?: boolean;
};
export type PlayedTurn = {
  number: number;
  player: string;
  summary: string;
  lines: { speaker: string; text: string }[];
};
export type RebuildContext = {
  foundation: string;
  openPromises: RebuildPromise[];
  facts: RebuildFact[];
  chronicle: string[];
  turns: PlayedTurn[];
};

/** Builds a fresh narrator prompt from durable, played state only. */
export function buildRebuildContext(input: RebuildContext): string {
  const sections = [
    clip("Основа", input.foundation, 8_000),
    clip("Открытые обещания", promiseText(input.openPromises), 4_000),
    clip("Факты", factText(input.facts), 16_000),
    clip("Летопись", input.chronicle.join("\n"), 16_000),
    clip("Последние сыгранные ходы", turnText(input.turns.slice(-8)), 32_000),
  ].filter((section) => section.length > 0);
  return `${sections.join("\n\n")}\n\nПиши следующий ход только по этой памяти. Несыгранные варианты и реакции не являются событиями истории.`;
}

function promiseText(promises: RebuildPromise[]): string {
  return promises
    .map(
      (item) =>
        `- ${item.id} (${item.who}, кому: ${item.to}; свидетели: ${item.witnesses?.join(", ") || "нет"}): ${item.what}`,
    )
    .join("\n");
}

function factText(facts: RebuildFact[]): string {
  return facts
    .filter((fact) => fact.relevant !== false || fact.secret === true)
    .map(
      (fact) =>
        `- ${fact.text}${fact.witnesses === undefined ? "" : ` (свидетели: ${fact.witnesses.join(", ") || "нет"}; знают: ${fact.knownBy?.join(", ") || "нет"})`}`,
    )
    .join("\n");
}

function turnText(turns: PlayedTurn[]): string {
  return turns
    .map((turn) => {
      const lines = turn.lines
        .map((line) => `${line.speaker}: ${line.text}`)
        .join("\n");
      return `Ход ${String(turn.number)}. Игрок: ${turn.player}\n${lines}\nПамять: ${turn.summary}`;
    })
    .join("\n\n");
}

function clip(title: string, text: string, limit: number): string {
  const trimmed = text.trim().slice(0, limit);
  return trimmed ? `${title}:\n${trimmed}` : "";
}
