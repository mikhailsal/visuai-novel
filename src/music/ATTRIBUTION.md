# Music credits

## Atlas Loop Lab

The owner supplied these eleven finished Ogg loops in the Atlas Loop Lab export
dated 30 November 2026. The export credits Stable Audio 3 Medium and specifies
no separate audio license. The game uses the original audio files and the
tempo, pulse, intensity, mood tags and weights supplied with each track.

| Catalogue ID          | Original title         | Written for       |
| --------------------- | ---------------------- | ----------------- |
| `round`               | Исследование           | Geographical game |
| `round-2`             | Тихая экспедиция       | Geographical game |
| `round-3`             | Стеклянный компас      | Geographical game |
| `quiet-meridian`      | Тихий меридиан         | Geographical game |
| `distant-coordinates` | Далёкие координаты     | Geographical game |
| `after-the-rain`      | После дождя            | Visual novel      |
| `clubroom`            | Окно в клубной комнате | Visual novel      |
| `archive-key`         | Ключ от архива         | Visual novel      |
| `first-tram`          | Первый трамвай         | Visual novel      |
| `night-guard-tea`     | Чай у сторожа          | Visual novel      |
| `car-lights`          | Огни вагона            | Visual novel      |

## GeoAISsr

`round-loop-horizon.ogg`, `round-loop-voyage.ogg`, and
`round-loop-suspense.ogg` are unchanged copies of the owner's local
`geoaissr` audio library (`../geoaissr/web/public/audio/`). The upstream audio
documentation dedicates these three generated Ogg loops to the public domain
under CC0 1.0. The full text is included in [LICENSE](LICENSE).

## Playback and sound effects

[tracks.json](tracks.json) lists each loop's qualitative tempo, pulse and
intensity. The narrator supplies Russian mood tags for each scene. A match for
a specific mood such as `доверие` takes precedence over matches for setting
alone (`дождь`, `ночь`, `спокойствие`). Within that ranking, the player uses
the sum of the matching weights, then the number of matches, then catalogue
order. It keeps a matching track at its current position, cross-fades to a new
match, fades out for `тишина`, and keeps playing through empty or unknown tags.

The reading click, two-note choice bell and final chord are original oscillator
and envelope arrangements in `effects.js`. The browser synthesizes them at
playback time, using the scene's volume and mute controls.
