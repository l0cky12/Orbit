# iPhone call verification

Build the iOS development client with the local Expo module included. Expo Go lacks this module. Use a synthetic conversation. Keep other audio sessions idle.

1. Choose the phone beside Dictate, then Local audio test. The built-in voice speaks a fixed sentence. The microphone stays open. With networking disabled the test should still speak and respond to speech if local recognition is installed.
2. On speaker and then headphones, record the phone model, OS, language, route and volume. Repeat ten times without talking and count unintended stops or replies. Then interrupt ten times. Use an external recording of the test with synthetic speech to measure tap to first audible sample and voice onset to last audible Bot sample. Report median and p95. Compare the same clips with 20 ms and 60 ms holds in activity(). Compare voiceChat and videoChat modes with voice processing enabled on both. Keep recognition local throughout.
3. Deny microphone permission, deny recognition separately, and try a locale without on-device recognition. Expect an explanation and no cloud fallback. Hang up during permission, listening and playback. Background the app, leave the chat and interrupt with a system call. Check the microphone indicator clears, playback stops and Dictate still works.
4. With a fixture daemon, start a regular call. Only recognized text should reach the existing chat route. Inspect captured requests for audio or WebSocket upgrades. Check another turn cannot speak, a pending draft survives, and no speech can approve a tool.

Windows can exercise the controller and Expo module discovery. The synthetic levels in test/local-call.test.ts measure gate decisions only. They do not measure an acoustic path, native recognition latency or actual cancellation.
