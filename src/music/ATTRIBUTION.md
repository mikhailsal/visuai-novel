# Music attribution

`round-loop-horizon.ogg`, `round-loop-voyage.ogg`, and
`round-loop-suspense.ogg` are unchanged copies of the owner's local
`geoaissr` audio library (`../geoaissr/web/public/audio/`). The upstream audio
documentation states that these generated Ogg loops are dedicated to the
public domain under CC0 1.0. The full CC0 1.0 text is included as `LICENSE`.

`tracks.json` is the writer-facing catalogue of Russian mood tags. Its pulse,
intensity, and tempo labels are qualitative descriptions, not invented BPM
measurements: they follow the owner's GeoAISsr audio reference (drone,
heartbeat and ticks; plucked bass and spacious strings; spacious pulse and
beacon notes). The player keeps a matching track at its current position,
cross-fades to a new match, fades out when a scene includes `"тишина"`, and
ignores an empty or unknown tag list. More specific dramatic tags outrank
setting tags; equal scores use the catalogue order so a saved scene never gets
a random track.

The reading click, two-note choice bell and final chord are original oscillator
and envelope arrangements in `effects.js`. The browser synthesizes them at
playback time, using the scene's volume and mute controls.
