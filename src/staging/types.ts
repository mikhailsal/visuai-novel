export type SpeechTag =
  "breath" | "sigh" | "gasp" | "chuckle" | "short pause" | "long pause";

/** Optional delivery notes for a line; they do not alter the displayed text. */
export type SpeechDirection = {
  style?: string;
  cues?: { before: string; tag: SpeechTag }[];
};

export type Line = {
  speaker: string;
  expression: string | null;
  text: string;
  speech?: SpeechDirection;
  /** The characters physically visible on this individual dialogue card. */
  cast?: string[];
};

export type PromiseNote = { who: string; to: string; what: string };
/** A memory promise explicitly distinct from the selected choice's effect. */
export type MemoryPromiseNote = PromiseNote & { independent?: true };
export type MemoryDelta = { facts: string[]; promises: PromiseNote[] };

export type ImageRequest =
  | { kind: "place"; id: string; name: string; look: string; time: string }
  | { kind: "hero"; name: string; look: string };

/** A portrait to start rendering before a named person is physically on stage. */
export type PortraitEvent = { kind: "portrait"; name: string; look: string };

export type Choice = {
  id?: string;
  label: string;
  reaction: Line[];
  effects: MemoryDelta;
};

export type MemoryEvent = {
  kind: "memory";
  summary: string;
  facts: string[];
  promises: MemoryPromiseNote[];
  resolved: { id: string; state: "kept" | "broken" }[];
};

export type StageEvent =
  | {
      kind: "stage";
      background: string;
      time: string;
      cast: string[];
      music: string[];
      request_image: ImageRequest | null;
      /** A one-scene visual variation of the canonical background. */
      background_look?: string;
    }
  | PortraitEvent
  | ({ kind: "line" } & Line)
  | { kind: "choices"; choices: Choice[] }
  | { kind: "end"; outcome: string }
  | MemoryEvent;

export type HeroContext = {
  id: string;
  name: string;
  poses: string[];
  look?: string;
  speech?: string;
  samples?: string[];
  wants?: string;
};

export type PlaceContext = {
  id: string;
  name: string;
  times: string[];
  look?: string;
};

export type StoryContext = {
  notes: string;
  opening: string;
  secret: string;
  knownBy: string[];
  outcomes: string[];
};

export type WorldContext = {
  notes: string;
  style?: string;
  heroes: HeroContext[];
  places: PlaceContext[];
  musicTags: string[];
  story?: StoryContext;
};

export type OpenPromise = PromiseNote & { id: string; witnesses: string[] };

export type SessionRef = {
  conversationId: string;
  completedTurn: number;
  cumulativeInput?: number;
};
export type SessionSnapshot = SessionRef & { tokenCount: number };

export type ChatMessage = { role: "user" | "assistant"; content: string };

export type TurnContext = {
  gameId: string;
  turnNumber: number;
  totalTurns: number;
  world: WorldContext;
  backdrops?: { place: string; time: string; look: string }[];
  openPromises: OpenPromise[];
  rebuild?: string;
  catchup?: string;
  chat?: { history: ChatMessage[]; user: string; references: string };
  transition?: {
    background: string;
    time: string;
    cast: string[];
    reaction: Line[];
  };
  draft?: { input: PlayerInput; events: StageEvent[] };
  session?: SessionRef;
};

export type PlayerInput =
  | { kind: "opening" }
  | { kind: "choice"; choiceId: string; label: string }
  | { kind: "typed"; text: string };

export interface Staging {
  readonly reuseConversation?: boolean;
  readonly continuationBuffer?: number;
  retire?(conversationId: string): Promise<void>;
  playTurn(context: TurnContext, input: PlayerInput): AsyncIterable<StageEvent>;
  repairTurn(context: TurnContext, problem: string): AsyncIterable<StageEvent>;
  sessionState?(context: TurnContext): SessionSnapshot | undefined;
}
