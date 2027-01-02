# Call verification

## iPhone

Build the iOS development client with the local Expo module included. Expo Go lacks this module. Use a synthetic conversation. Keep other audio sessions idle.

1. Choose the phone beside Dictate, then Local audio test. The built-in voice speaks a fixed sentence. The microphone stays open. With networking disabled the test should still speak and respond to speech if local recognition is installed.
2. On speaker and then headphones, record the phone model, OS, language, route and volume. Repeat ten times without talking and count unintended stops or replies. Then interrupt ten times. Use an external recording of the test with synthetic speech to measure tap to first audible sample and voice onset to last audible Bot sample. Report median and p95. Compare the same clips with 20 ms and 60 ms holds in activity(). Compare voiceChat and videoChat modes with voice processing enabled on both. Keep recognition local throughout.
3. Deny microphone permission, deny recognition separately, and try a locale without on-device recognition. Expect an explanation and no cloud fallback. Hang up during permission, listening and playback. Background the app, leave the chat and interrupt with a system call. Check the microphone indicator clears, playback stops and Dictate still works.
4. With a fixture daemon, start a regular call. Only recognized text should reach the existing chat route. Inspect captured requests for audio or WebSocket upgrades. Check another turn cannot speak, a pending draft survives, and no speech can approve a tool.

Windows can exercise the controller and Expo module discovery. The synthetic levels in test/local-call.test.ts measure gate decisions only. They do not measure an acoustic path, native recognition latency or actual cancellation.

## Android

Build the app with the steps in `apps/mobile/README.md`. Calls need Android 13 or later. Steps 1 to 4 above apply here too, without the separate permission for recognition and the two voice modes. Also check:

1. Remove the microphone permission, start a call and allow it in the dialog. The call goes on and shows Listening.
2. On a phone without speech recognition for its language, start a call. Android offers the download, and the call ends with a notice that says so.
3. During a call, `adb shell dumpsys audio` shows one recorder of the app. After Hang up, and after you leave the app, it shows none.

An emulator has no echo canceller. Check on a phone with its speaker on that a reply does not interrupt itself.
