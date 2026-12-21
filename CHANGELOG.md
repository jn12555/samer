# Changelog

## 2.0.2 · 21 December 2026
- Voice following rebuilt: pauses move the text instead of the clock, so it no longer waits after a finished sentence or runs ahead of one
- Soft voices are heard: the level is judged against the room and the speaker, in the voice range only
- The real speaking speed is learned; a tap or the clicker shows the next phrase at any time

## 2.0.1 · 21 December 2026
- Choosing “Follows my voice” asks for the microphone at once and shows a live level and “I can hear you” before the start; a refusal is explained and can be repeated instead of silently running without the voice

## 2.0 · 21 December 2026
- The text can follow the voice: it moves while the speaker talks and waits in silence. The level is measured on the device; nothing is recorded or sent
- Time light around the screen edge; spoken words step back; sections shown as a strip of time
- Editor coloured as on stage, with buttons for sections, emphasis, pauses and key messages
- Start page led by the latest speech, with the last run

## 1.1 · 21 December 2026
- New view: one phrase at a time, beside the scrolling text. Long sentences are broken where a speaker would breathe, never inside a name or a figure
- Phrases run by themselves or are advanced by tap, arrow key or clicker
- Result after each speech: time against the slot, time per section and, when advancing by hand, the own speaking pace
- Moving the mouse brings the controls back while a speech runs

## 1.0 · 21 December 2026

**On stage**
- New pacing: every paragraph gets the time its words need, so the text stays with the speaker
- Measure my speaking pace: read a passage aloud and Samer sets the speed
- Pause marks add one second; titles and key messages no longer count as speech
- The slot clock stops at the end and shows how the speech landed; a speech that is too long says how many words to cut
- With venue Wi-Fi that is connected but dead, the saved copy opens after three seconds

**Writing and keeping**
- Write or paste a speech directly, or import .txt files; Ctrl+B for emphasis; suggestions for missing key messages
- Back up all speeches to one file and restore them on any device
- Reopening a shared link keeps the edits made on that device; damaged storage is set aside instead of overwritten

**Security and privacy**
- Fonts and document readers ship with the app; the browser refuses connections to any other server
- PDF reader runs with its safe setting (CVE-2024-4367)

**Quality**
- Labelled controls, keyboard focus kept inside open panels, reduced-motion support
- Exported files carry their fonts
- Automated tests in `tests/`

## Beta · 10 October 2026
- First published version
