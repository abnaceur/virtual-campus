# 1122 campus Reel

Main file: `1122-campus-reel.mp4` — 21 seconds, vertical 1080 × 1920, 30 fps, H.264/AAC, burned-in English captions.

Uses the local FFmpeg rendering and edge-tts narration workflow used for `/home/abn/project/hall-restaurent-POC/video/`. No application code was changed.

## Sources

- Campus: `1122-maps/final-mapp-1122.json`, the newest local map file by modification time when this Reel was made. Rendered from its actual tiles and original tileset images. This is not a claim that the file is the currently deployed map.
- Bottom logo: the existing `1122-assets/1122-logo-black.png`, composited on white without redrawing the mark.
- Learners and presenter: existing Pipoya character sprites in `play/public/resources/characters/pipoya/`.
- Voice: synthetic American female `en-US-AvaNeural`, rate -3%, pitch +2 Hz, matching the restaurant walkthrough.

The female presenter is a pixel avatar with American female narration, not a filmed or photorealistic speaking woman. Learner walking paths, online dots, connections and discussion bubbles are staged promotional animation; no live learner sessions or messages are represented. The voice indicator is decorative animation, not a measured waveform. There is no background music.

Companions: `1122-campus-reel.en.srt`, `1122-narration.mp3`, `narration-script.md`, `1122-campus-reel-cover.jpg`, and `validation.json`. Local rendering intermediates are under `.work/`.
