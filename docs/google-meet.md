# Take notes in Google Meet

Use a local Bot on a Linux computer. You don’t need to install Chrome: Skydocked can [download a browser for your Bots](#set-up-the-browser). Skydocked for Windows does not have Google Meet yet. The Bot uses a separate browser. The default participant runs in the background. On desktops configured for the [local guest window](#local-guest-window), the card tells you who completes the guest form. It reads Meet’s live captions with the microphone and physical camera blocked. Keep the computer awake and Skydocked running until the Bot leaves.

## Set up the browser

Do this once. If Chrome or Chromium is already installed, Skydocked uses it and skips this step.

1. Paste a Meet link into the Bot’s chat or open **Add meeting**.
2. Choose **Set up browser**. Skydocked downloads Google Chrome from Google, about 150 MB, and needs about 850 MB of free space while it installs. [Chrome’s terms](https://www.google.com/chrome/terms/) apply.
3. Wait for the invitation or meeting form. You don’t need to restart Skydocked.

All Bots share this browser program. Each Bot has its own sign-ins, and none of them can see the browser you use. Skydocked looks for a new version once a day. An open call stays in the version it started with.

The browser is in `~/.agentd/browser`. To remove it, quit Skydocked and delete that folder. On Ubuntu, the setup can stop with a [message about the sandbox](troubleshooting.md#the-browser-cannot-start-its-sandbox-on-ubuntu).

## Join from the chat

1. Tell everyone the Bot will take notes and obtain permission. The Bot never speaks. Chat invitations use the Bot’s [model provider](reference.md#configuration) for the recap. For notes that stay on this computer, use [Add meeting](#join-from-the-meeting-window) with the model off.
2. Paste the Meet link or invitation into the Bot’s private chat. A short request like `join this meeting` works too. If there are several calls, pick one. Skydocked uses only the meeting code. This joins a current call and cannot schedule one for later.
3. Check the guest name and [avatar video preview](#share-the-avatar-as-video). A Bot called Pip appears as **Pip (AI Bot) - transcribing**. A chat invitation always uses a fresh guest browser, even if you saved a profile in **Add meeting**. Under **How should I join?**, choose **Integrated private browser (Electron)** if available or **Automatic in Chrome** to have the Bot fill in its name and click **Ask to join** or **Join now** once. Choose **Assisted in the private tab** or **Assisted** in Chrome to review the name and click yourself, or **Manual** to complete the whole form. The choice applies to this invitation and keeps the same private recap.
4. Choose **Just take notes** to keep Meet chat closed or **Let people talk to me** to allow public text replies to questions. You can also **Cancel**. Your choice confirms permission. Automatic approvals cannot make it for you. A new invitation replaces the previous one. Unused invitations expire after 30 minutes or a restart.
5. If a [guest window](#local-guest-window) opens, leave it open. If you see **Finish joining**, check the complete name and click **Ask to join** or **Join now** once. In automatic mode the Bot submits the request. **Requesting entry** means the join control was activated. **Waiting for the host** means Meet showed a waiting screen. The organizer can check **People** for the guest name and choose **Admit** or **Bring in** if listed. **In the call, waiting for captions** means the Bot has joined. **Taking notes** appears when the first words arrive.
6. With replies on, wait for the Bot’s introduction. Say or type “Pip, what did we decide?” to get a public text answer. **Stop replying** cancels pending replies and keeps notes running. The Bot can flag a request such as scheduling an event for private review. It cannot act on meeting requests.
7. Ask “What have I missed so far?” for live excerpts. Say “Done, give me a rundown” in the private chat or choose **Leave meeting** to finish. The Bot posts one private recap when the call ends. Open **View saved notes** to check the final captions. If no words arrived, the card explains why no notes were saved.

### Change the Bot’s avatar

On the invitation or in **Add meeting**, choose **Change avatar** next to the guest name. Pick a shape and colour or choose **Upload photo**, then **Save**. This updates the Bot throughout Skydocked, including the live meeting card. Changing the avatar updates the preview and keeps the meeting link and your video choice.

Other participants see the guest name in Meet. [Google’s signed-out guest form](https://support.google.com/meet/answer/9303069?hl=en) has no documented photo option. If you use a [saved Google profile](#google-sign-in), Google manages its [profile picture](https://support.google.com/accounts/answer/27442?hl=en) separately.

### Share the avatar as video

**Share avatar as video in Meet** starts checked for every supported signed-out meeting on Linux. This includes Assisted, Manual and Automatic entry, background guests and **Add meeting**. The video tile shows the Bot above a fixed **AI note taker** label. Meet and the host control whether participants see it.

1. Review the preview before you approve the invitation or choose **Join meeting**. Only use an image you have permission to share. Google can receive the image as soon as the guest browser opens, before admission.
2. Leave **Animate avatar** checked for gentle hops, glances and blinks. Uploaded photos bob without added eyes. The six-second animation loops independently of the desktop window and does not track participants or respond to speech. Uncheck it for a still image. If your system requests reduced motion, the preview starts still.
3. To join without video, uncheck **Share avatar as video in Meet**. This choice lasts for this invitation or form, even if you edit the avatar, switch entry modes or correct the link.
4. With video selected, Skydocked tries to start the avatar once on the guest form. In a visible guest window, continue without the microphone and check the preview. You can turn video off in that window. Skydocked leaves it off. Changes to the Bot’s appearance apply to the next call.

The physical camera and microphone stay blocked. Avatar video requires a compatible browser and Bubblewrap at `/usr/bin/bwrap` with user namespaces. If isolation fails, the attempt stops. You can start a new attempt with avatar video unchecked. Saved Google profiles and desktops without Bubblewrap keep video off.

### Local guest window

The signed-out browser runs on the Linux desktop running Skydocked. Keep the tab or window open on that meeting. With [avatar video](#share-the-avatar-as-video) enabled, choose **Continue without microphone** if offered. The instructions below for skipping both devices apply when video is off.

- **Integrated private browser (Electron)** is preselected when Electron is configured and there’s no explicit preference. After approval, the Bot opens one private tab, enters its disclosed name and requests admission once if Meet offers the form. The host may need to admit it. Choose **Show preview** on the meeting card to see the tab in Skydocked. The read-only image refreshes about once a second. It can show participants, chat and shared screens. Use **Hide preview** to stop it.
- **Assisted in the background** is the default on Hyprland. The Bot opens Chrome on a hidden workspace and fills in the name. Chrome doesn’t appear or take the focus. When the card says **Ready for you to join**, choose **Show Meet**, check the full name and click **Ask to join** or **Join now** yourself within five minutes. Skydocked never clicks it for you. Chrome goes out of sight again once Meet shows the waiting room or the call, and captions continue. Choose **Show Meet** at any time to see it, for example to turn on CC. Closing that window ends the call. If Hyprland refuses the change, Chrome opens in front of you as in **Assisted**. This mode reads Meet’s captions and has no local speech recognition.
- **Assisted in the private tab** opens the same Electron browser in a visible window. The Bot fills in the name if Meet offers a form. Check the full name and click **Ask to join** or **Join now** yourself within five minutes. If you dock the tab before joining, pop it out again to click. This mode keeps avatar video, local speech consent and the private recap available.
- Choose **Pop out tab** to use the full Meet controls, including **CC**. **Dock tab** or **Return to Skydocked** hides the window and keeps the same call running. Closing the window ends the call. Neither docking nor previewing reloads the page or sends a new admission request.
- **Automatic in Chrome** is the default when only the Chrome guest window is configured. Approve the invitation in Skydocked and leave the Chrome window open. The Bot stays signed out, fills in the disclosed name, waits for an enabled **Ask to join** or **Join now** button and clicks once. The host may still need to admit it.
- **Assisted** waits for you to submit the request. Skydocked tries to continue without devices, selects guest access if offered and fills an empty name field once. If a prompt remains, continue without devices as a guest. Check the full name against the card and click **Ask to join** or **Join now** yourself within five minutes. If the name is missing or different, choose **Copy guest name** and paste it into **Your name**.
- **Manual** and **Add meeting** leave the form to you. Choose **Continue without microphone and camera**, then **Continue as guest** if offered. Choose **Copy guest name** on the Skydocked card and paste the complete name into **Your name**. Click **Ask to join** or **Join now** once within five minutes. The Bot waits for you to do this.
- **Automatic in Electron (experimental)** appears when the separate Electron browser is configured. It submits once in a private Electron tab and supports optional local speech recognition.

The integrated tab can reuse cacheable resources in memory during one meeting. The separate Electron window has its HTTP cache off. Both start with a new signed-out session and use the same local network filter. Neither keeps cookies or cached files for the next meeting. Changing the cache cannot guarantee guest access.

The card shows each step as the form loads. Leave automatic entry to the Bot. In manual mode use the whole name, including **(AI Bot) - transcribing**. If Meet asks again about devices after you submit the form, choose **Join without microphone and camera**. Editing the name after submission can stop the connection. No mode resubmits an unchanged form.

The host may need to choose **Admit** or **Bring in**. Skydocked waits for the waiting message to clear and checks for both **Leave** and a captions or presentation control before reading captions or opening chat. If the host moves the Bot back to the waiting room, it pauses captions and replies, discards pending answers and marks the gap in the notes. It can resume when the host brings it back.

If captions stay off, choose **CC** or **Captions and translation → Turn on captions** in the guest window. See [Google’s live captions guide](https://support.google.com/meet/answer/15077804?hl=en). The Bot does not select a translation language. Replies require an in-page Meet chat with a send button.

Choose **Leave meeting** in Skydocked when done. Closing the window, reloading or leaving the meeting page ends the connection. Skydocked never retries a refused or cancelled join automatically.

If Meet refuses the guest before admission, Skydocked stops the attempt and keeps the refusal visible. The guest window goes offline. You can read the message for as long as you need. Close the window directly or choose **Close private tab** or **Close guest window** on the card to discard the temporary profile. This frees the Bot for another meeting. Quitting Skydocked also closes the window.

A guest window cannot override the organizer’s access policy or a Google refusal. If there’s no form, stop there. Never sign in or open other sites in this temporary window.

To enable this on another Linux desktop, set `browser.meetGuestWindow` in `~/.agentd/config.json` to the absolute path of a trusted Chromium or Chrome for Testing executable that supports local unpacked extensions. Restart Skydocked. Regular branded Chrome can ignore these extensions. The guest window uses a fresh signed-out profile, separate from any saved Bot or personal profile. Keep that browser updated independently. On Hyprland with a Lua configuration the card preselects **Assisted in the background**. To override the card’s default, set `browser.meetGuestEntry` to `"integrated"` for the private tab (requires Electron) or `"automaticChrome"` for Chrome. Set it to `"integratedAssisted"` for a user click in the private tab, `"assisted"` for a user click in Chrome, `"manual"` to require manual entry for every invitation or `"automatic"` to use Electron when configured and Chrome otherwise. Restart after changes. The separate saved-profile flow is unchanged.

To offer Electron entry, set `browser.meetGuestElectron` to the absolute path of a trusted, up-to-date standalone Electron executable. Restart Skydocked. These options were tested offline with Electron 45.8.0 on Linux. The window shows the Bot’s initial and name locally before it opens Meet. Other participants see the disclosed guest name. The tab uses a fresh in-memory session, keeps the browser’s automation indicator and adds `SkydockedMeetBot/1.0` to its browser identifier. All Chrome modes rely on Meet captions. A refusal or startup failure ends the attempt. Skydocked never switches browsers during a call.

### Optional local speech recognition

If your desktop has a trusted copy of whisper.cpp and a local speech model, set `browser.meetGuestSpeech` to an object with absolute paths for `program` (the `whisper-cli` executable) and `model` (for example, `ggml-base.en.bin` for English). This requires both guest browsers above. Restart Skydocked.

For an integrated tab, choose **Pop out tab** first. With everyone's permission, check **Allow local speech if CC is off** in the Electron guest window. It starts unchecked for each call. After admission, Skydocked can transcribe incoming audio if Meet exposes a compatible stream and captions are off. Uncheck it to stop. Moving to the waiting room or losing call controls stops recognition. Meet captions take priority when available. If the window reports no audio or recognition fails, turn on **CC** in Meet.

Audio stays in memory on this computer. Recognized words follow the same rules as captions, including local storage, model summaries for chat invitations and any enabled replies. Check names, dates and decisions against what people said. Local speech can miss words or make mistakes and cannot identify speakers. This option cannot affect Google's admission decision.

Clear an explicit `integrated` or `integratedAssisted` preference, remove `meetGuestSpeech` and `meetGuestElectron` and restart to use Chromium for all three guest entry options. Also remove `meetGuestWindow` and `meetGuestEntry` to restore the background participant.

### When the Bot leaves

The Bot leaves when the host ends the call or removes it. It also leaves by itself:

- One minute after everyone else left.
- After ten minutes if nobody else joined.
- After an hour in which nobody spoke.
- When someone in the call says or types the Bot’s name and “leave the call”. Anyone can do this, also when the Bot answers no questions. Then they have to say it, because the Bot does not read the chat.

## Join from the meeting window

Use this to choose each setting yourself, or to take notes without a model. These notes stay out of your Bot’s chat.

1. Ask the participants for permission to take notes. Tell them if you plan to use a model provider or let the Bot answer in chat.
2. Open the Bot’s conversation in Skydocked and choose **Add meeting**. In a narrow window, use the calendar button.
3. Paste the full link, for example `https://meet.google.com/abc-defg-hij`. Skydocked uses only the meeting code. For a nickname or a Calendar event, open the invitation and copy its Meet link.
4. The Bot joins as a guest by default. Only this manual window lets you opt into a [saved profile](#google-sign-in) under **Profile options**.
5. To take questions from participants, turn on **Reply in Meet chat**. Confirm permission and choose **Join meeting**. If a guest window opens, complete the [guest form](#local-guest-window). The host may need to admit the Bot. You can cancel while it waits.
6. Look for **Taking notes** and check the latest words. **In the call, waiting for captions** means the Bot has joined but has yet to receive speech. You can close the dialog and reopen it with **View meeting**.
7. Choose **Leave meeting** when you finish. If the host ends the call for everyone, the Bot leaves on its own. Open **Add meeting** and select the time under **Past meetings** to read, copy or delete notes. **Show captions** lets you check the original words against the notes.

Each Bot can join one call at a time. A link starts a call now. It does not schedule future joins.

See the [join dialog](images/meet-join.png) and [live caption preview](images/meet-notes.png) for a simulated call with Pip.

## Google sign-in

This optional setup is only for the manual meeting window. For example, an organization may provide an approved identity for its own meetings. Ask the organizer about their rules. A saved profile never changes how the Bot joins from chat.

You don’t need Google Cloud, an API key or OAuth. Connecting Google Calendar in Skydocked does not sign the Bot in to Meet.

1. Create a Google account for the Bot. Give it a name that tells people it takes notes.
2. Choose **Add meeting → Profile options → Sign in with Google**. Sign in directly in the Chrome window, then close it within ten minutes. Skydocked never asks you to paste a password or cookies.
3. Add the account’s email address to the guests of the Calendar event, or ask the organizer to add it.
4. Under **Profile options**, select **Use this Bot’s saved Google profile** for that meeting. Meet shows the name on the account. The chat command still uses the Bot’s Skydocked name.

If Google asks you to sign in again, choose **Open Google sign-in**. A saved Chrome profile can outlast a login. **Remove profile** deletes that local profile and keeps your notes.

### Let the Bot join as you

Sign the Bot in with your own account if you can’t invite another one, for example in the meetings of a work account that admits only its organization. You need no other account and no invitation for it. If you are already in the call, the Bot chooses **Join here too** and leaves your connection alone.

- Others can see your account in the call twice. Tell them that one of the two is an assistant that takes notes.
- Your messages and those of others get an answer if they are addressed to the Bot. The answers appear under your name and start with the Bot’s name, such as **Pip (AI):**.
- The saved profile is signed in to your account. Skydocked uses it only for Meet and this sign-in, but anyone who can read your files can use it. **Remove profile** deletes it.
- Your organization decides whether you can sign in here. It can require a managed device or browser, or not allow note takers. Skydocked does not get around that. Ask your administrator if Google refuses the sign-in.

Sign-in needs a graphical desktop. If the button is missing, check that the local daemon can open windows on that desktop. If the window stays blank, unlock the desktop’s keyring. Chrome waits for it before it loads a page. If you set `browser.path` in `~/.agentd/config.json`, point it at a full browser executable and restart Skydocked.

## Notes and replies

Skydocked saves the captions it receives and groups excerpts into notes on your computer. It looks for English phrases that suggest decisions, follow-ups and corrections. The notes include questions and a sample of the discussion. Check **Updates** for corrections to earlier statements. Skydocked saves no meeting audio or video.

Check quotes and speaker names before sharing notes. Captions can miss words. When Meet changes a speaker’s name while correcting the text, Skydocked can keep an earlier draft or assign words to the wrong person.

With **Reply in Meet chat** on, the Bot writes once in the Meet chat that it takes notes. Anyone can then ask it something. Say its name at the start of a sentence, and it answers in the chat after you pause for two seconds. Or type its name at the start of a message in the meeting’s chat box.

- `@Pip` asks for a recap.
- `@Pip what did we decide?` looks for decisions.
- `@Pip any action items?` looks for follow-ups.
- `@Pip what about the budget?` looks for matching captions.

If Meet opens a list of people when you type `@`, write `Pip, what did we decide?` instead. If someone in the call has the same name as the Bot, the Bot can answer a sentence that was for them.

In the meeting window, replies start off for each call. Local replies quote this call. Everyone in the chat can see them. [Continuous meeting chat](https://support.google.com/meet/answer/9308979) can keep them after the call.

In the meeting window, **Use the Bot’s model** is off by default. Turning it on sends caption text to the Bot’s configured provider for a summary. If replies are on, it also sends addressed questions and caption context as people ask. Long calls use selected excerpts. Your provider’s fees and retention policy apply. The model receives no Bot chat history or tools. Skydocked saves the captions before it asks for a summary. Choose **Use saved excerpts** to stop waiting. Skydocked also keeps the excerpts if the model fails or takes longer than three minutes. Check any names, deadlines and commitments against **Show captions** before you act on a summary.

Skydocked keeps notes and captions in the local daemon database, separate from your Bot’s memory. If the Bot joined from its chat, the notes are in that chat too, and the Bot can read the captions of calls started in that chat when you ask about them. People in a call cannot give the Bot work: a model without tools writes the answers and the notes. Deleting a record in **Past meetings** removes both. That does not remove a message in the chat. Removing a Bot or choosing **Start over** deletes the meeting history and saved Google profile. Skydocked Home does not transfer meeting notes, captions or profiles. Existing database backups can retain older copies.

## Verify the guest window offline

On Linux, install the repository dependencies with Node.js 24 and the Go toolchain used for the daemon. The test needs a full Chromium or Chrome for Testing executable with unpacked extension support, Bubblewrap (`bwrap`) with user namespaces, Xvfb with `xvfb-run`, `xauth`, `xdotool`, OpenSSL and NSS `certutil`. From the repository root run

```sh
ORBIT_CHROMIUM=/absolute/path/to/chrome npm run verify:meet
```

To exercise both automatic browsers alongside assisted and manual Chrome entry, set both paths.

```sh
ORBIT_MEET_ELECTRON=/absolute/path/to/electron ORBIT_CHROMIUM=/absolute/path/to/chrome npm run verify:meet
```

The Electron check uses an in-page audio stream and a simulated recognizer. To test real local recognition on synthetic English speech, install `espeak-ng` and `/usr/bin/whisper-cli` and add `ORBIT_MEET_WHISPER_MODEL=/absolute/path/to/ggml-base.en.bin` to the command.

On a Hyprland desktop, `npm run verify:meet:background` checks **Assisted in the background** with the same `ORBIT_CHROMIUM`. It runs a second Hyprland out of sight with only loopback, so your windows and focus stay as they are.

The check builds the daemon and runs a private virtual display in a network namespace with only loopback. The browser connects to a local HTTPS fixture. Set `ORBIT_MEET_STARTUP_CHECKS=40` with Electron to check the local proxy on 40 fresh sessions before running the rest of the suite. A disposable profile trusts the fixture certificate. No Google account, meeting link or model key is needed. With Electron it also checks per-call cache isolation, a stalled 403 response, a broken connection, user submission in the private tab, preview updates, popping out and docking during admission and refusal. It checks automatic, assisted and manual entry, denied device permissions, avatar hops and independent eye movement in all three modes with microphone capture denied, respecting a manual video stop, a simulated lookup refusal, waiting, caption corrections, reply consent, the private recap and cleanup. The last checks use the compiled daemon, a temporary database and a simulated model. A pass cannot establish that Google will deliver a request or admit the Bot.

## Test guest access

Use only a fresh, disposable meeting expressly authorized by the organizer and participants. Keep real private meeting settings unchanged. Check the organizer’s guest policy first. [Google’s guide to joining without an account](https://support.google.com/meet/answer/9303069?hl=en) describes the guest form. Its [host controls guide](https://support.google.com/meet/answer/9302870?hl=en) also warns that anonymous users and third-party note takers using **Ask to join** can be denied automatically, without host action.

Check **Host controls → Meeting access** with the organizer. **Open** may allow anyone with the link to enter without knocking. **Waiting room** is separate. A disposable room with **Bring in automatically** off can test the host’s manual approval step. A co-host joining can bring everyone in.

Have the organizer join first. Send the Bot the link privately and choose **Just take notes**. Keep the [guest window](#local-guest-window) open if it appears. Follow the card’s instructions for the guest form. The organizer can check **People** for the exact guest name in [both admission queues](https://workspaceupdates.googleblog.com/2026/02/safeguarded-guest-admit-flow-in-google-meet.html) and **In the waiting room**. Admit only the expected guest if listed. If Meet refuses entry, stop. Record the time and the last stage shown, without sharing the link or meeting contents.

Say “We agreed to release on Thursday.” Then say “Correction, make that Friday at noon.” Check the latest words, leave and confirm the corrected time in the saved captions and recap. If a separate test with public replies is authorized, choose **Let people talk to me**. Wait for the introduction, then say or type “Pip, what did we decide?” with the Bot’s name. Expect a public text reply if chat is available. Delete the test notes and any test chat messages you no longer need.

## If the Bot cannot join or take notes

- **Meet stopped me before I could ask to join** means Meet refused the lookup or displayed its refusal screen before submission. A device prompt can still cover the message. There is no request for the host to admit. Verify the link with the host. If an ordinary signed-out browser shows the name field on that same link, the two sessions got different results. A working guest form for a person cannot guarantee access for a Bot. Keep private meetings restricted.
- **Meet refused entry without giving a reason** covers other generic refusals, including after a click. The Bot stops and never switches accounts or retries automatically.
- **Guest access or sign-in restrictions** can come from the organizer, Workspace policy or Google itself. [Google’s host controls](https://support.google.com/meet/answer/9302870?hl=en) say anonymous visitors and third-party note takers using **Ask to join** can be denied automatically. In Trusted and Restricted meetings the host may never see a request. [Waiting rooms](https://support.google.com/meet/answer/16523457?hl=en) are a separate setting and cannot override an access restriction.
- **Requesting entry** lasts up to one minute without confirmation. **Waiting for the host** lasts up to five minutes. The organizer can check both admission queues and **In the waiting room** in People. A waiting screen alone doesn’t prove that the host received a request.
- **Troubleshooting a refusal** starts with the `Google Meet admission` entries in the [daemon log](troubleshooting.md#read-the-log-of-agentd). They record the guest flag, entry mode, observed stage and elapsed milliseconds without the link, account or meeting text. The preceding `Google Meet guest window` entry identifies Chromium or Electron and includes the Electron version when applicable. For a guest window, a change of prompt can also appear as `loading`, `media`, `guest`, `name`, `ready` or `sign_in`. A sign-in prompt alone does not establish that an account is required. A stop includes a reason such as `no_guest_entry`.
- **HTTP 403** on `no_guest_entry` means Google refused the signed-out session’s meeting lookup. This can happen with the host present and **Anyone with the meeting link can ask to join** checked. The host has no request to approve. The status does not identify which rule Google applied. Stop on refusal and keep the meeting’s access settings intact.
- **Lookup timing** comes from the browser’s existing resource timings. When available, `lookupStatus` records the HTTP status. Electron observes response headers so it can stop on a 403 before the response body finishes. The `Google Meet guest network` log records the stage (`document` or `lookup`) and numeric HTTP status or connection failure category (`proxy`, `tls` or `connection`). A connection failure alone does not establish a refusal. The guest window log reports `httpCache` as `memory` or `off`. In the guest window, `lookupAtMedia` describes the lookup when you or the Bot chose **Continue without microphone and camera**. It had finished (`complete`), was in progress (`pending`), or started later (`not_started`). An absent field means the order is unknown. A last prompt of `media` alone cannot establish the order or cause. Skydocked never replays the lookup or logs its URL or response body.
- **No captions**. Check whether the host can turn on captions in Meet. The Bot waits up to 30 seconds for captions in the background, or two minutes in a guest window. A silent room produces no notes. If people are speaking and the preview stays empty, leave and check the call’s caption language and availability.
- **Chat unavailable**. The host can disable chat. In the meetings of a work account, Meet can show the chat in a frame of Google Chat, which only the background participant can use. Some versions of Meet use yet another chat panel. If the Bot found no chat it could use, the notes say so, and the [log](troubleshooting.md#read-the-log-of-agentd) has the line `the Google Meet chat` with what it found. That line has no messages or names. The Bot can still take notes without chat. If several people ask questions at once, the Bot can hold three questions while it replies. Ask again if Skydocked says it skipped a question.
- **Waiting for Meet to reconnect**. If the call controls disappear, Skydocked waits up to 20 seconds for them to return. If Meet reloads the page or removes the Bot, Skydocked saves the captions it has. It won’t request entry again on its own.
- **Interrupted call**. Check past meetings for the latest saved captions. Skydocked does not automatically rejoin after a restart. The Bot leaves after eight hours, 10,000 caption rows or 500,000 characters, whichever comes first.

Skydocked asks Meet for its English web controls. Google can change the layout or require an account check. Test guest access before relying on the Bot. Google’s [Meet Media API preview](https://developers.google.com/workspace/meet) is closed to new signups. The [Meet REST API](https://developers.google.com/workspace/meet/api/guides/overview) manages spaces and meeting records. Neither supplies this local participant.

## HTTP API

When `active.status` is `refused`, the guest window is disconnected and `active.warning` explains the refusal. No request is pending. Use `/:id/leave` to close the window and save the original reason in history. No captions or summary are generated.

When the overview includes `supportsAvatarVideo: true`, the desktop sends an optional `avatarFrame` with a signed-out join or invitation decision. Omitting it keeps video off. A still image uses a single base64-encoded 640×360 I420 frame. With `supportsAvatarMotion: true`, the desktop can instead send a 640×360 background, a 220×220 body, optional 144×60 eyes and 120 bounded poses. The daemon composites these layers at 20 frames per second into a temporary video of about 40 MiB in the disposable guest profile.

The response includes `active.avatarVideo: true` when selected. This indicates the requested source and cannot confirm what other participants see.

The overview includes `guestWindow`. When true, `guestEntry` is the preselected chat choice. The desktop sends this choice explicitly. When `integrated` is true, choose `integrated` to submit once in a docked Electron tab. When `assistedBackground` is true, choose `assistedBackground` to keep Chrome out of sight until the user asks for it. `POST /{id}/private-tab` with `popOut` or `dock` shows or hides it, and `active.tabVisible` reports the result. When `integratedAssisted` is true, choose `integratedAssisted` to require a user click in that tab. The active call reports `active.integrated` and, once ready, `active.tabVisible` (true when popped out). Use `automaticChrome` to submit once in Chrome. When `guestElectron` is true, `automatic` selects Electron, otherwise it uses Chrome. The other choices are `assisted` and `manual`. Older clients that omit the choice keep assisted entry unless a default was explicitly configured. A guest call started with `/join` uses manual entry there. During `active.status = "guest_window"`, the owner completes the form. During automatic entry the status stays `opening` until submission. The optional `active.guestPrompt` indicates the current step, one of `loading`, `media`, `guest`, `name`, `ready` or `sign_in`. During assisted entry, `active.assisted` is true on the guest form. The `ready` prompt means the name matches and the owner still needs to submit. The daemon rejects an entry selection without a guest window or a non-manual selection on a manual-only desktop.

Use the [local daemon’s authentication header](reference.md#http-api). Skydocked Home does not expose these routes. Start each path with `/v1/meetings/bots/:bot` using a Bot id from `GET /v1/agents`. Actions return the updated overview unless the table says otherwise.

| Method | Append to the path | JSON body | Result |
|---|---|---|---|
| GET | Nothing | | Browser availability, saved profile status, pending chat offer, active call and history |
| POST | `/:id/decide` | `{mode, token, code, useModel}` or `{"mode":"cancel"}` | Use the current offer’s id, token and one listed code. Choose `notes` or `replies` and set `useModel` to true. Optionally include `entry` with a guest entry choice. Older clients can send `manual: true` instead. Chat always uses a guest. Account fields are rejected. |
| POST | `/sign-in` | `{}` | Opens Chrome for the Bot. Wait for `signingIn` to become false. |
| DELETE | `/profile` | | Removes the saved Google profile. |
| POST | `/join` | `{link, consent, signedIn, replies, useModel}` | Returns 202 while the Bot requests entry. Check `active.status` for progress. |
| POST | `/:id/private-tab` | `{"action":"preview"}`, `{"action":"popOut"}` or `{"action":"dock"}` | Controls only the active integrated tab. Returns `visible` and, for a ready preview, a base64 `jpeg`. |
| POST | `/:id/leave` | `{}` | Cancels entry or leaves the call and saves notes. |
| POST | `/:id/mute` | `{muted}` | Stops or resumes the answers in a call that takes questions. |
| POST | `/:id/skip-summary` | `{}` | Stops a pending summary and keeps the saved excerpts. |
| GET | `/notes/:id` | | Returns `{notes, captions}` for a finished call. |
| DELETE | `/notes/:id` | | Removes that call’s record, notes and captions. |

For `/join`, pass the full Meet URL as `link` and all four booleans. Set `consent` to `true` only with permission to take notes. Set `signedIn` to use this Bot’s saved Chrome profile, `replies` to answer public mentions and `useModel` to send captions to the configured provider. Set all three to `false` for a guest taking local notes. Use `active.id` to leave or skip a summary. Once the call finishes, look for that id in `history` and check `notice` for any interruption.
