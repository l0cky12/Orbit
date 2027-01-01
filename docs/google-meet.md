# Record a call and get a report

Tell a Bot to join your Google Meet call. Skydocked opens the call in your browser, records it on this computer, and puts a report into the chat when the call ends. You need the desktop app on Linux.

No Bot takes part in the call. Skydocked listens to what your browser plays and to your microphone, so Google has nobody to refuse.

![The report of a call in the chat](images/meeting-card.png)

## Before the first call

1. Install `pactl` and `parec`. They are part of the PulseAudio tools, in the package `libpulse` on Arch, `pulseaudio-utils` on Debian, Ubuntu and Fedora.
2. Download a speech model in **Settings > Voice**. Recordings use the same model as dictation, or another one that is on this computer. They never use a speech service, also when dictation does.
3. Optional: connect Google Calendar, so that you can leave out the link.

## Join a call

1. In a Bot’s chat, write `join the meeting` and paste the Google Meet link. The link alone is enough.
2. Your default browser opens the call. Choose Google’s own **Join now** button there.
3. The Bot says that it is recording. The others in the call cannot see that, so tell them and get their permission.

There is nothing to confirm in Skydocked. While it records, every chat shows **Recording** at the top, with **Mute**, **Stop** and **Keep on this computer**.

If you leave out the link, Skydocked takes the call from your calendar when exactly one is on now or starts within ten minutes. Otherwise it asks for the link. If you are already in a call, write `record this call`. That works with any call in your browser, not only Google Meet.

Only a message that you type in a Bot’s chat can start a recording. A link in a web page, an email, a file, a quote or a message of another Bot cannot.

## During the call

Write these in any Bot’s chat:

| Message | What happens |
|---|---|
| `what did I miss?` | The Bot tells you the latest decisions, tasks and numbers. |
| `mute` or `unmute` | Skydocked stops or starts listening to your microphone. This does not mute you in the call. A sentence that you are still saying when you mute is left out whole. |
| `keep it on this computer` | From now on, no words of the call go to a model. See [Calls that stay on this computer](#calls-that-stay-on-this-computer). |
| `stop recording` | The recording ends, and the report follows. |

The recording ends by itself:

- Half a minute after you leave the call. Skydocked sees that your browser holds neither the microphone nor a connection to a call any more. Muting yourself, a silent stretch, new headphones or a short reconnect do not end it, and what you say in that half minute is thrown away. A call that is gone for longer than half a minute, such as after a long loss of the network, counts as over. Write `record this call` when you are back.
- Not by itself while another page in the same browser uses the microphone or has a call. Write `stop recording`.
- When someone in the call says the Bot’s name and “stop recording”. Nothing else that people say can make Skydocked do anything.
- After an hour in which nobody spoke, or after eight hours.

## The report

The report has the title, the time, the people, where the time went, a section for each topic, the next steps, and what people asked the Bot to do. Lines that start with **Decided:** were settled, and **Still open:** was not. The minutes come from the recording. The model only says where a topic starts.

![An open report with the time for each topic](images/meeting-report.png)

Check names, dates and tasks against the **Transcript** at the end of the report before you act on them. Speech recognition mishears names and numbers.

- The transcript knows two speakers, **You** and **Others**. The report names a person only if somebody said the name in the call, or if they are a guest of the calendar event. Otherwise the owner of a task stays empty.
- If the model fails, the transcript is still there. Choose **Try again** in the chat or write `try the report again`.
- **Delete meeting** removes the report, the notes and the transcript together. The line in the chat stays and says that the meeting is gone. What the Bot itself answered about the call stays in the chat for you to read, but no model gets it any more.

**Settings > Meetings** has all past meetings, also those from before reports.

## Calls that stay on this computer

For a call about students, health or anything else that may not leave your computer:

- Write `join and keep it on this computer` with the link.
- Or write `keep it on this computer` during the call. What was said before may already have gone to your provider. Nothing goes there after that. It also works for an hour after the call.
- Or turn on **Keep every call on this computer** in **Settings > Meetings**. It holds for all calls until you turn it off, and no message in a chat can override it.

You get the transcript and no report. No model gets a word of the call, not the title from your calendar, and not later in the chat either: when you ask the Bot about the call, it cannot read it. What the Bot wrote after it had read a call is left out too, from the moment that you keep that call on this computer. While the setting is on, that holds for older calls too. What the Bot had already saved to its memory or a file, or given to another chat, stays there, so remove that yourself. `what did I miss?` shows the last words as they were said.

`you can use AI for this call` turns the report on again. It covers only what is said after that.

## What goes where

| | A normal call | A call that stays on this computer |
|---|---|---|
| Sound | Stays in memory until it is text, and is never saved or sent | The same |
| Words | The Bot’s model provider and this computer | This computer |
| Report | This computer | None |
| Chat | “Here is the report of your call”, without a word of it | “Its transcript stayed on this computer” |

At the start, the Bot names the provider that gets the words. The model that writes the report has no tools, so nothing that people say in a call can make it act. Your provider’s fees and its rules for keeping data apply. [Security](../SECURITY.md#calls) has the details.

## If something goes wrong

Skydocked says in the chat what is wrong.

- **The Skydocked app is not open on this computer**. The app records, and `agentd` alone cannot. Open it and ask again.
- **There is no speech model on this computer**. Download one in **Settings > Voice**.
- **I can’t hear your microphone**. Skydocked records the others and keeps trying. Check that a microphone is connected.
- **Your browser plays no sound yet**. Join the call in the browser. If the sound is on, check that your default browser is the one with the call.
- **Others appear as You**. Use headphones. Skydocked removes the sound of the speakers from the microphone when PipeWire can do that.
- **Another tab is in the transcript**. Skydocked hears everything that the browser plays. Pause other tabs.

A Bot that you moved to a cloud computer cannot record. Ask a Bot on this computer.

## Google profiles from before

Bots could once join a call themselves, with a Google account of their own. That is gone, because Google turned them away. If a Bot signed in then, its Chrome profile is still in `~/.agentd/google-meet/profiles` and holds that sign-in. Remove it in **Settings > Meetings**. Removing the Bot removes it too.

## HTTP API

Use the [local daemon’s authentication header](reference.md#http-api). Skydocked Home does not have these routes. Every path starts with `/v1/meetings`, and every answer is the overview unless the table says otherwise.

| Method | Append to the path | JSON body | Result |
|---|---|---|---|
| GET | Nothing | | `{active, history, keepLocal, profiles}` for this computer |
| PUT | `/settings` | `{keepLocal}` | Keeps every call on this computer, or stops doing so. |
| GET | `/:id` | | One meeting with its report in `content`, its `lines` and `catchUps` |
| DELETE | `/:id` | | Removes the meeting with its report and transcript. |
| POST | `/:id/stop` | `{}` | Ends the recording. |
| POST | `/:id/mute` | `{muted}` | Stops or starts listening to the microphone. |
| POST | `/:id/local` | `{local}` | Keeps this call on this computer, or stops doing so. |
| POST | `/:id/report` | `{}` | Writes the report again after it failed. |
| DELETE | `/profiles/:id` | | Removes a saved Google profile. |

No route starts a recording. Send the message `join the meeting <link>` to the Bot’s session instead. The routes below are for the desktop app, which does the recording. They answer 409 when the recording is over.

| Method | Append to the path | JSON body | Result |
|---|---|---|---|
| POST | `/recorder/claim` | `{}` | Waits up to 25 seconds for a start and gives `{start}`, which is `{id, link}` or null. |
| POST | `/:id/begin` | `{app, hearsYou}` | The recording runs. |
| POST | `/:id/fail` | `{reason, detail}` | It cannot run. `reason` is `no_model`, `no_sound_tools` or `other`. |
| POST | `/:id/captions` | `{captions, hearsMeeting, hearsYou, gap, ended}` | Adds words and gives `{muted, stopping}`, which the app obeys. A caption is `{id, speaker, text, start, end}` with times in milliseconds, and a known `id` replaces that line. Send this every second or two, also without captions. |
| POST | `/:id/finish` | `{}` | The last words have arrived. |
