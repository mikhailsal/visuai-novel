# Milestone 1 evaluation

The game was exercised with the installed Antigravity CLI and `gemini-4-carbon-low`. The runs shared a prepared depot world and opening. Each run had its own SQLite save. Timings below measure when the runtime exposed an event to the driver. Published results contain aggregates and scene-level observations. Raw provider sessions and transcripts stay local.

## Promise and witness checks

All six planned 12-turn stories and one additional verification run reached their endings. In three planned stories, the driver reopened a saved conversation after turn six. In the other three, it removed the save’s conversation reference and continued from SQLite in a new conversation. The last row is the additional verification after the narrator’s instructions were revised. Parentheses identify the turn in which the CLI opened or resumed.

| Run      | Provider sessions                | Median first line (s) | Opening (s) | After reopening (s) |
| -------- | -------------------------------- | --------------------: | ----------: | ------------------: |
| resume5  | open (1) → resume (7) → open (8) |                 11.88 |       19.65 |               11.80 |
| resume6  | open (1) → resume (7) → open (8) |                 10.59 |       19.37 |               14.19 |
| resume7  | open (1) → resume (7)            |                  9.67 |        9.72 |               10.30 |
| rebuild2 | open (1) → open (7)              |                  9.47 |       12.23 |               10.66 |
| rebuild3 | open (1) → open (7)              |                  8.07 |       12.52 |               12.78 |
| rebuild4 | open (1) → open (7)              |                 13.24 |       14.11 |               12.85 |
| rebuild5 | open (1) → open (7)              |                 11.95 |       13.58 |               10.67 |

The reader offered to return a blue mug to Семён Ильич before dawn, then returned it and asked the people nearby what they remembered. A review of the dialogue for all six original runs found that each ending recalled fulfillment. All six SQLite promises ended in `kept`. No line established that an absent character knew the promise before learning about it. Two stories repeated the handoff or distinguished a second handoff from the first.

Two original rebuild runs exposed a witness error. Семён Ильич and Вера were both on screen when the player typed the promise. Only Вера appeared in the following scene’s cast. The engine had taken the witnesses from that later scene, dropping the recipient. The corrected engine takes player promises from the scene where the input occurred and character promises from the scene where the character spoke. Replaying the two affected provider recordings through the corrected store saved both original witnesses in both cases. In the additional live run, the recipient was also present in the continuation’s cast.

The first two resume runs opened an extra conversation after the first resumed response. The CLI reports cumulative input usage across requests. Persisting the preceding total let the third run resume after turn six and finish using the same conversation.

## Forty-turn story

One continuous save reached its ending on turn 40. The SQLite game was `finished` with 40 completed turns. A provider interruption on turn eight exposed a missing private choices event in the recovery draft. The driver reopened the same save after the durable draft was corrected. On turn 29 the writer tried to end the story early. The engine preserved the visible lines, rejected the premature ending and continued that turn from the saved prefix. On turn 21, the narrator rejected the player’s suggestion that someone had given them a gold violin and returned to the ongoing inspection.

| Measurement                                | Observed                                              | Target                               |
| ------------------------------------------ | ----------------------------------------------------- | ------------------------------------ |
| Warm first line, median                    | 8.07 s across 35 observed turns                       | ≤8 s                                 |
| First line after an observed fresh opening | turn 1 (13.47 s), turn 14 (8.43 s), turn 23 (12.79 s) | ≤20 s each                           |
| First reaction available to the harness    | 36 observations, maximum 13 ms                        | <500 ms on screen                    |
| Wait after finishing the reaction          | Human click timing unmeasured                         | >2 s on at most 25% of choice clicks |

The first lines on turns eight and 29 were already on disk when the driver reconnected and are excluded from the latency metrics. Provider opens were recorded on turns 1, 8, 8, 14, 23, 29. Opens during recovery count separately from fresh opens between completed turns. The run crossed revisions of the recovery code. A human playthrough is still needed to measure the post-reaction wait at the reader’s pace and judge the story.

## Browser, illustration and sound checks

Chrome completed a six-turn recorded game with reloads during a choice reaction, midway through dialogue, on the last readable line, and at the ending. Separate runs covered a lost request, a lost response after commit, failed preparation, a narrator retry after a reload, late-arriving lines and choices, verbatim typed text, and entering a second custom world. Both lost-action cases produced one child turn and two reactions.

The signed-in Codex illustrator produced a depot background, two neutral character sprites and a referenced expression variant. A screenshot of the illustrated scene appears in the README. With the illustrator unavailable, the browser can continue with placeholders.

All three Ogg files matched the GeoAISsr originals byte for byte. Chrome decoded them at 48 kHz and rendered 100 ms on either side of each loop boundary. Each rendered sample matched the corresponding wrapped source sample. Listening quality and the author’s assessment of the writing remain open.
