# 0013: Pictures and videos are converted once, by the window

Date: 2026-12-31 · Decided by: Claude, for Jay's Image or video generator

## Decision

- The browser part of the app decodes a file when it is added (WebCodecs through the `mediabunny` library, or a video
  element where that is missing), scales it to at most 640 pixels and 30 frames a second, and sends each frame to the
  engine as a JPEG. The engine stores them as a clip in `media/` in the data folder and never sees a video codec.
- Each clip that plays has one thread that decodes a few frames ahead. The frame loop takes the nearest frame that is
  ready and never waits. The thread ends when nothing plays the clip.
- Clips belong to the PC, not to a session file (they are too large). A scene refers to a clip by id.

## Why

A video decoder that runs for weeks in the engine would be the largest risk to the lights: ffmpeg is a big download with
its own licence terms, and Windows' own decoders can fail with a graphics driver. The WebView already plays nearly every
format. Frames that stand on their own also make looping, trimming, playing backwards and fading a loop into itself
cheap and exact, and a loop costs the same after a month as after a minute.

## Cost

Adding a clip takes time (about a quarter of its length without help from the graphics card) and disk space (roughly
0.5 MB a second). A clip can't be a live source; a camera or a stream would need another way in.
