# Take notes in Google Meet

Skydocked can take notes in two ways, both on a Linux computer:

- [Record the call on this computer](#record-a-call-on-this-computer) if you are in it yourself. Nobody has to let a Bot in, and it works with any call that plays sound here.
- [Send a Bot](#join-from-the-chat) if it should join without you or answer questions in the call. Google can refuse Bots.

## Record a call on this computer

You need the desktop app, `pactl` and `parec` from the PulseAudio tools, and a [speech model](#speech-model-for-recordings) on this computer.

1. Tell everyone that you record, and get their permission. They cannot see it, because no Bot appears in the call.
2. Join the call as usual, for example in your browser.
3. Open a Bot’s conversation in Skydocked and choose **Add meeting**. **Where is the call?** picks a browser that plays sound. Check it, or choose **Everything this computer plays**.
4. Turn on **Use the Bot’s model** if you want a written summary. It sends the transcript to the Bot’s model provider. Without it, Skydocked groups the words into notes on this computer.
5. Choose **Start recording**. The button in the chat changes to **Recording**, and you can close the dialog.
6. When the call ends, choose **Recording**, then **Stop recording**. Skydocked writes down the last words and saves the notes under **Past meetings**.

The transcript has two speakers, **You** for the microphone and **Others** for the call. It does not tell the others apart, and it can mishear names and numbers.

- Skydocked records all sound of the chosen program. Another browser tab that plays sound gets into the notes too.
- Muting yourself in the call does not mute the recording. Choose **Mute my microphone here** for that. The call is still recorded.
- Use headphones if you can. Skydocked removes the sound of the speakers from the microphone when PipeWire can do that. Otherwise the others can appear a second time as **You**.
- The recording stops by itself after an hour in which nobody spoke, after eight hours, or when someone says the Bot’s name and “stop recording”.
- Sound stays in memory until it is text. Skydocked saves no audio.

### Speech model for recordings

Recordings use the model from **Settings > Voice** that also writes down dictation. They never use a speech service, also when dictation does. If you have not chosen a model on this computer, Skydocked uses one that you downloaded.

## Send a Bot to the call

Use a local Bot. You don’t need to install Chrome: Skydocked can [download a browser for your Bots](#set-up-the-browser). Skydocked for Windows does not have Google Meet yet. The Bot joins the call in its own browser, which works in the background and shows no window. It reads Meet’s live captions with the microphone and camera blocked. Keep the computer awake and Skydocked running until the Bot leaves.

## Set up the browser

Do this once. If Chrome or Chromium is already installed, Skydocked uses it and skips this step.

1. Open **Add meeting**, or the **Browser** tab next to a chat.
2. Choose **Set up browser**. Skydocked downloads Google Chrome from Google, about 150 MB, and needs about 850 MB of free space while it installs. [Chrome’s terms](https://www.google.com/chrome/terms/) apply.
3. Wait for the meeting form. You don’t need to restart Skydocked.

All Bots share this browser program. Each Bot has its own sign-ins, and none of them can see the browser you use. Skydocked looks for a new version once a day. An open call stays in the version it started with.

The browser is in `~/.agentd/browser`. To remove it, quit Skydocked and delete that folder. On Ubuntu, the setup can stop with a [message about the sandbox](troubleshooting.md#the-browser-cannot-start-its-sandbox-on-ubuntu).

## Join from the chat

This is the quickest way. The Bot needs a [model](reference.md#configuration), and a [browser](#set-up-the-browser) and [Google sign-in](#google-sign-in) from an earlier setup.

1. Tell the people in the call that a Bot will take notes. It sends their words to your Bot’s model provider.
2. Copy the Meet link. In the Bot’s chat, write `join this meeting` and paste the link.
3. The Bot asks whether people in the call can talk to it. Choose **Allow people to talk to me** or **Just take notes**. Approve the call if Skydocked asks.
4. If Meet asks you to let the Bot in, choose **Admit**. The Bot says in your chat when it is in.
5. To ask something, say or type the Bot’s name first, such as “Pip, what did we decide?”. The Bot answers in the Meet chat. It never speaks.
6. When the call ends, Skydocked posts the notes in your chat. During the call, you can tell the Bot in your chat to leave, to stop answering people, or to answer them again. Later, you can ask the Bot for its meeting notes.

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
4. Choose how the Bot should join. [Sign it in](#google-sign-in) with a Google account that the host has invited. Without an account, a Bot called Pip asks to join as **Pip (notes)**. Meet often turns these guests away.
5. To take questions from participants, turn on **Reply in Meet chat**. Confirm permission and choose **Join meeting**. The host may need to admit the Bot. You can cancel while it waits.
6. Look for **Taking notes** and check the latest words. **Waiting for the first caption** means the Bot has joined but has yet to receive speech. You can close the dialog and reopen it with **View meeting**.
7. Choose **Leave meeting** when you finish. If the host ends the call for everyone, the Bot leaves on its own. Open **Add meeting** and select the time under **Past meetings** to read, copy or delete notes. **Show captions** lets you check the original words against the notes.

Each Bot can join one call at a time. A link starts a call now. It does not schedule future joins.

See the [join dialog](images/meet-join.png) and [live caption preview](images/meet-notes.png) for a simulated call with Pip.

## Google sign-in

Give the Bot a Google account and have the host invite it. Google says Meet [automatically denies](https://support.google.com/meet/answer/9302870) signed-out visitors and note-taking bots that ask to join, so the host may never see a request. With the default access setting, an account invited through the Calendar event can join without asking.

You don’t need Google Cloud, an API key or OAuth. Connecting Google Calendar in Skydocked does not sign the Bot in to Meet.

1. Create a Google account for the Bot. Give it a name that tells people it takes notes.
2. In Skydocked, choose **Add meeting**, then **Sign in with Google**. Sign in directly in the Chrome window, then close it within ten minutes. Skydocked never asks you to paste a password or cookies.
3. Add the account’s email address to the guests of the Calendar event, or ask the organizer to add it.
4. Join the meeting. Skydocked uses the saved profile unless you clear **Use this Bot’s saved Google profile**. Meet shows the name on the account. The chat command still uses the Bot’s Skydocked name.

If Google asks you to sign in again, choose **Open Google sign-in**. A saved Chrome profile can outlast a login. **Remove profile** deletes that local profile and keeps your notes.

### Let the Bot join as you

Sign the Bot in with your own account if you can’t invite another one, for example in the meetings of a work account that admits only its organization. You need no other account and no invitation for it. If you are already in the call, the Bot chooses **Join here too** and leaves your connection alone.

- Others can see your account in the call twice. Tell them that one of the two is an assistant that takes notes.
- Your messages and those of others get an answer if they are addressed to the Bot. The answers appear under your name and start with the Bot’s name, such as **Pip (AI):**.
- The saved profile is signed in to your account. Skydocked uses it only for Meet and this sign-in, but anyone who can read your files can use it. **Remove profile** deletes it.
- Your organization decides whether you can sign in here. It can require a managed device or browser, or not allow note takers. Skydocked does not get around that. Ask your administrator if Google refuses the sign-in.

Sign-in needs a graphical desktop. If the button is missing, check that the local daemon can open windows on that desktop. If the window stays blank, unlock the desktop’s keyring. Chrome waits for it before it loads a page. If you set `browser.path` in `~/.agentd/config.json`, point it at a full browser executable and restart Skydocked.

## Notes and replies

Skydocked saves the captions it receives and groups excerpts into notes on your computer. It looks for English phrases that suggest decisions and follow-ups. The notes include questions and a sample of the discussion. Skydocked saves no meeting audio or video.

Check quotes and speaker names before sharing notes. Captions can miss words. When Meet changes a speaker’s name while correcting the text, Skydocked can keep an earlier draft or assign words to the wrong person.

With **Reply in Meet chat** on, the Bot writes once in the Meet chat that it takes notes. Anyone can then ask it something. Say its name at the start of a sentence, and it answers in the chat after you pause for two seconds. Or type its name at the start of a message in the meeting’s chat box.

- `@Pip` asks for a recap.
- `@Pip what did we decide?` looks for decisions.
- `@Pip any action items?` looks for follow-ups.
- `@Pip what about the budget?` looks for matching captions.

If Meet opens a list of people when you type `@`, write `Pip, what did we decide?` instead. If someone in the call has the same name as the Bot, the Bot can answer a sentence that was for them.

Replies start off for each call. Local replies quote this call. Everyone in the chat can see them. [Continuous meeting chat](https://support.google.com/meet/answer/9308979) can keep them after the call.

**Use the Bot’s model** is off by default. Turning it on sends caption text to the Bot’s configured provider for a summary. If replies are on, it also sends addressed questions and caption context as people ask. Long calls use selected excerpts. Your provider’s fees and retention policy apply. The model receives no Bot chat history or tools. Skydocked saves the captions before it asks for a summary. Choose **Use saved excerpts** to stop waiting. Skydocked also keeps the excerpts if the model fails or takes longer than three minutes. Check any names, deadlines and commitments against **Show captions** before you act on a summary.

Skydocked keeps notes and captions in the local daemon database, separate from your Bot’s memory. If the Bot joined from its chat, the notes are in that chat too, and the Bot can read the captions of past calls when you ask about them. People in a call cannot give the Bot work: a model without tools writes the answers and the notes. Deleting a record in **Past meetings** removes both. That does not remove a message in the chat. Removing a Bot or choosing **Start over** deletes the meeting history and saved Google profile. Skydocked Home does not transfer meeting notes, captions or profiles. Existing database backups can retain older copies.

## Check a private test call

Create a Calendar event with a Meet link and invite only the Bot’s account. Join as the host in your own browser. Turn on **Reply in Meet chat** and send a test Bot. Admit it if Meet asks. Say “We agreed to release on Friday.” Check the words in **View meeting**. Send `@Pip what did we decide?` with the test Bot’s name and check for one reply. Leave, read the saved notes, delete the record and remove any test profile.

## If the Bot cannot join or take notes

- **Meet turned the Bot away**. This refusal can have several causes, and Meet does not say which. It appears for a wrong link, and other note takers have seen it as guests. Check the link, then use an account that the host has invited. Skydocked does not retry or disguise the Bot.
- **Waiting for the host**. The Bot asks once and leaves after five minutes if nobody admits it. A host or Workspace administrator can refuse guests or restrict the call. Skydocked respects that decision.
- **No captions**. Check whether the host can turn on captions in Meet. The Bot leaves if it cannot enable them within 30 seconds. A silent room produces no notes. If people are speaking and the preview stays empty, leave and check the call’s caption language and availability.
- **Chat unavailable**. The host can disable chat. In the meetings of a work account, Meet can show the chat in a frame of Google Chat, which the Bot can use too. Some versions of Meet use yet another chat panel. If the Bot found no chat it could use, the notes say so, and the [log](troubleshooting.md#read-the-log-of-agentd) has the line `the Google Meet chat` with what it found. That line has no messages or names. The Bot can still take notes without chat. If several people ask questions at once, the Bot can hold three questions while it replies. Ask again if Skydocked says it skipped a question.
- **Waiting for Meet to reconnect**. If the call controls disappear, Skydocked waits up to 20 seconds for them to return. If Meet reloads the page or removes the Bot, Skydocked saves the captions it has. It won’t request entry again on its own.
- **Interrupted call**. Check past meetings for the latest saved captions. Skydocked does not automatically rejoin after a restart. The Bot leaves after eight hours, 10,000 caption rows or 500,000 characters, whichever comes first.

Skydocked asks Meet for its English web controls. Google can change the layout or require an account check. Try a private call before relying on the Bot. Google’s [Meet Media API preview](https://developers.google.com/workspace/meet) is closed to new signups. The [Meet REST API](https://developers.google.com/workspace/meet/api/guides/overview) manages spaces and meeting records. Neither supplies this local participant.

## HTTP API

Use the [local daemon’s authentication header](reference.md#http-api). Skydocked Home does not expose these routes. Start each path with `/v1/meetings/bots/:bot` using a Bot id from `GET /v1/agents`. Actions return the updated overview unless the table says otherwise.

| Method | Append to the path | JSON body | Result |
|---|---|---|---|
| GET | Nothing | | Browser availability, saved profile status, the active call and history |
| POST | `/sign-in` | `{}` | Opens Chrome for the Bot. Wait for `signingIn` to become false. |
| DELETE | `/profile` | | Removes the saved Google profile. |
| POST | `/join` | `{link, consent, signedIn, replies, useModel}` | Returns 202 while the Bot requests entry. Check `active.status` for progress. |
| POST | `/record` | `{consent, app, useModel}` | Returns 202 and starts a record for a call on this computer. The daemon does not record. The desktop app sends the words. |
| POST | `/:id/captions` | `{captions, hearsMeeting, hearsYou, gap}` | Adds words to a recording. Each caption is `{id, speaker, text}` with the speaker `You` or `Others`. A known `id` replaces that line. Send this at least every 40 seconds, also without captions. Returns 409 when the recording is over. |
| POST | `/:id/leave` | `{}` | Cancels entry, leaves the call or ends the recording, and saves notes. |
| POST | `/:id/mute` | `{muted}` | Stops or resumes the answers in a call that takes questions. |
| POST | `/:id/skip-summary` | `{}` | Stops a pending summary and keeps the saved excerpts. |
| GET | `/notes/:id` | | Returns `{notes, captions}` for a finished call. |
| DELETE | `/notes/:id` | | Removes that call’s record, notes and captions. |

For `/join`, pass the full Meet URL as `link` and all four booleans. Set `consent` to `true` only with permission to take notes. Set `signedIn` to use this Bot’s saved Chrome profile, `replies` to answer public mentions and `useModel` to send captions to the configured provider. Set all three to `false` for a guest taking local notes. Use `active.id` to leave or skip a summary. Once the call finishes, look for that id in `history` and check `notice` for any interruption.
