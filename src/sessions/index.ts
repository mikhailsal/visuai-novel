import type { SessionSnapshot } from "../staging/index.js";

export function needsRebuild(
  turnNumber: number,
  session: SessionSnapshot | undefined,
): boolean {
  return (
    turnNumber > 1 &&
    (session === undefined ||
      session.completedTurn > turnNumber - 1 ||
      session.completedTurn < 1 ||
      session.tokenCount >= 60_000)
  );
}
