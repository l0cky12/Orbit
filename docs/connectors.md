# Connect an app

Open **Apps** in the account menu or press Ctrl+Shift+M. Choose an app to see which tools it offers your Bots.
Select **Your apps** to see everything you’ve added, including apps that are turned off or need you to sign in again. Select **Manage** beside an app to check its status or change its settings.
[Reference](reference.md#connectors) lists the routes and the limits, and [Design](design.md#connectors) explains which tools ask first and where the keys are kept.

| Service | Ways to sign in | What the bots can do |
| --- | --- | --- |
| GitHub | Browser sign-in when configured, otherwise GitHub CLI or a personal access token | Repositories, issues and pull requests through GitHub’s server |
| GitLab.com | Browser sign-in | Work with projects, issues, merge requests and pipelines |
| Gmail | The browser in builds with Google sign-in | Search and read mail, create drafts, and send mail |
| Google Calendar, Sheets, Docs, Slides, and Tasks | The browser in builds with Google sign-in | Manage events, edit spreadsheets, add text to documents and presentations, and create and complete tasks |
| Google Drive, Sites, and Contacts | The browser in builds with Google sign-in | Find files and sites, inspect their details, and look up contacts |
| Existing Google Workspace connections | Manage an existing sign-in under **Apps > Your apps** | Access depends on the original grant |
| Slack | The tokens of your own Slack app | Read, search, and post messages. Events in Slack can start a routine. |
| Vercel | Browser sign-in | Work with the teams, projects, and deployments you authorize. Some tools can make changes. |
| Tailscale | The browser | List the devices in your tailnets, look up names, and check whether Skydocked can reach a device |

## Connect an app through Skydocked Home

When you are signed in to [Skydocked Home](skydocked-home.md#connect-apps), **Apps** shows the apps of the computer that runs Home. You can connect every listed app from any signed-in device.

1. Select **Connect** and sign in on the page that opens in your browser.
2. Return to Skydocked when the page says that you are signed in. Google can ask a second time first.

The desktop app finishes the sign-in by itself. While it waits, it takes the last page of the sign-in on `127.0.0.1` of your computer, where no other device can reach it. It passes the address to Home and stops when the sign-in ends.

If the last page does not load, copy its address, paste it into the field under the sign-in, and select **Finish**. This happens in these cases:

- You sign in on a device without the desktop app.
- The desktop app or the computer that runs Home has an older version of Skydocked.
- The app uses a client ID that you made yourself, and another program on your computer uses the port of its address. Skydocked keeps the address that you registered with the service.

Treat the address as private. It works once, and only for the sign-in that waits.

You cannot add a custom app or use the sign-in of a command-line program through Home. Set those up on the computer that runs Home. They do not appear in **Apps** on your signed-in devices, but the Bots of Home can use them.

If **Apps** says that Home runs an older version, update Skydocked on the computer that runs Home.

## Set permissions for app actions

Open a connected app in Marketplace and expand **Permissions**. Select an action name to see its description and exact tool name. **Reads** contains actions the app marks read-only. **Writes & mixed** includes actions with unknown access and actions that can both read and make changes.

- **Default** follows the review mode in Settings.
- **Always allow** lets the action run in chats without routine review. Confirm only for actions you trust. A single action such as Cloudflare’s Execute can cover many operations.
- **Never allow** blocks the action even in Run everything.

**Set all** changes only the listed actions. New actions start on Default. These choices cover every Bot and account on the connection. Bot blocks, mandatory confirmations and provider access limits still apply. Scheduled tasks and outside events retain their review rules. Skill packs inherit the permissions of the tools they call.

Uninstalling the app or removing the last account clears Always allow choices. Saved blocks remain. Skydocked also clears an allow choice when a refreshed list drops the action or changes its read-only status.

## Block an app for one Bot

Open the Bot’s **Manage** dialog. Under **Block connected apps**, turn on the block and choose **Save**. The block covers every account on that connection, including future sign-ins. It applies to the Bot’s chat, background workers and routines. A different Bot follows its own settings. Turning a block off leaves **Settings > Permissions** in force.

Manage shows the default account when the app supplies one. A request can select a different account. If access is unavailable, check Marketplace and the daemon version before relying on any changes. Old example switches have no effect.

These blocks cover calls through the connected app’s tools. They do not disconnect an account, revoke a request already sent, erase earlier chat history or control independent access through a browser or another connection.

## Uninstall an app

Open the app page, choose **Uninstall** and review which accounts and local data Skydocked will remove. Confirm to disconnect the app for all Bots on this computer. Other computers keep their connections. Uninstalling Slack removes local triggers and workspace tokens. Uninstalling Obsidian leaves your vaults and notes in place.

## GitHub

### Choose repositories with the GitHub App

1. In **Apps**, select **Sign in with GitHub**. Choose your GitHub identity in the browser.
2. If this is your first installation, choose your personal account or an organization on GitHub.
3. Choose **All repositories** for current and future repositories or **Only select repositories** to name each one. GitHub controls which option appears first.
4. Review the permissions and install the app. If GitHub asks you to request approval, an organization owner must approve it. Sign in again if Skydocked times out before approval.
5. Return to Skydocked. Check the username and **Repository access** for each installation. Skydocked shows **Connected** when GitHub lists the tools.

GitHub grants the user token access across all installations of this app that you can use. Each private repository must be available to both you and the app. Public repositories remain readable. A selected installation can have no repositories in common with your account.

Select **Manage access** to change an installation on GitHub. An organization owner may need to make the change. Select **Check now** to refresh the access summary in Skydocked. Use **Add an account or organization** to install the app elsewhere with the same GitHub identity. Use **Sign in again** to switch identities.

**Cancel** leaves any previous connection in place. **Disconnect** removes the local grant. To remove the app for everyone on an account, use GitHub's installation settings.

If the browser did not open, select **Open the sign-in page**. If the final page cannot load, paste that page's address into the waiting Skydocked dialog. Treat the address as private. If Skydocked shows **Choose repositories**, select it to finish installation.

[View the installation prompt](images/github-install.png) or [an example with two accounts](images/github-access.png).

### Other GitHub sign-in methods

Select **Connect** next to GitHub. If the daemon has a GitHub OAuth client ID, Skydocked opens [GitHub's device page](https://github.com/login/device) on the computer you are using. Enter the short code shown in Skydocked and review the permissions. After you approve, Skydocked shows your GitHub username. Expand **Permissions** to see available actions.

If the tab did not open, select **Open the sign-in page**. Select **Cancel** to stop a pending request or **Sign in** to get a new code.

If the daemon has no client ID, Skydocked offers two options.

- To use GitHub CLI, run `gh auth login` on the computer running the daemon. Select **Check again**, verify the account, then select **Use this sign-in**.
- To use a [personal access token](https://github.com/settings/personal-access-tokens/new), grant only the repository access you need. Paste the token into **Personal access token** and select **Connect**.

To switch methods or retry a browser connection that failed because the client ID was missing, select **Manage**, then **Disconnect**. Select **Connect** again.

### Configure GitHub for a distribution

For repository selection, [register a GitHub App and deploy the broker](../infra/oauth-broker/README.md#set-up-a-provider). Set these public values as GitHub Actions variables for release builds, or export them before `npm run build`. To override the packaged values, set both in the environment of `agentd` and restart it.

```sh
SKYDOCKED_GITHUB_BROKER=https://oauth.example.com
SKYDOCKED_GITHUB_APP_SLUG=your-app-slug
```

Use the exact HTTPS origin and the slug from `https://github.com/apps/your-app-slug`. Keep the client secret on the broker. The GitHub App takes priority over device sign-in. Existing connections keep their original permissions until you sign in again or disconnect them.

### Configure the older device sign-in

[Register a GitHub OAuth app](https://github.com/settings/applications/new), enable device flow and set `SKYDOCKED_GITHUB_CLIENT_ID` to its public client ID in the environment of `agentd`. Restart the daemon. This flow uses no client secret or inbound callback. GitHub asks for a callback URL during registration. You can use the app's homepage for this device-only flow.

Skydocked requests `repo` and `read:org`. These allow access to private repositories and organization membership. Check your organization's OAuth policy before connecting.

## GitLab

1. In **Apps**, select **Connect** next to GitLab and sign in on GitLab.com.
2. Approve access. Skydocked shows **Connected** when GitLab lists the tools.

GitLab gives this access the `mcp` scope. The top-level group of a project must allow the GitLab MCP server. If GitLab refuses, ask an owner of that group. [GitLab's guide](https://docs.gitlab.com/user/model_context_protocol/mcp_server/) lists the requirements and the tools.

For your own GitLab server, add a [custom app](#your-own-server) with the address `https://gitlab.example.com/api/v4/mcp`.

## Google

### Connect Google apps

1. Open **Apps**.
2. Select **Connect** next to a Google app. Choose an account in your browser and approve the requested permissions.
3. Return to Skydocked and select **Manage** beside the app. Check that **Connected** appears next to the right email address.

If you only need one app, start there. You can add more later. When you connect another Google app, choose a saved account or sign in with another one. Sheets, Docs, Slides, and Sites use Drive metadata to find files. This permission alone does not connect the Drive tools.
If you decline part of a request, Skydocked leaves your existing apps connected. Try again with just the apps you want.

Use **Open the page** if your browser did not open. **Cancel** stops a pending sign-in.
Use **Add another account** to connect another address. **Make default** changes the preferred account for that app alone.
Use the pencil beside an account to name it. The name follows that Google account across apps. A request such as “Send this from work” uses the account named work. If a name is ambiguous or unavailable, the Bot should ask which account you mean. An unnamed request uses the default for that app. Check the address on each approval before you accept.

If **Connect** is unavailable, your build has no Google sign-in. Install the latest package. If you build Skydocked yourself, pull the latest code and build again with a network connection. Maintainers can check [Set up Google for Skydocked](google-setup.md).

Use **Settings > Permissions** to write rules for Google actions. For example, add “Ask before sending Gmail” under **Ask first**.

To remove every account from one app, open it and choose **Uninstall**. All local Bots lose access to that app's tools. Other Google apps keep using their existing accounts. Choose **Connect** to install the app again.

### AI providers and Google data

The AI provider you use for a chat or routine can use every Google app and account you connect. There is no setting to turn this off for one provider. Versions with a **Stop sharing** button saved your choices, but Skydocked no longer applies them after the update.

A provider can receive account addresses, tool results and earlier chat content, including when a routine runs while you are away. Switching providers sends the new one the chat so far. Connecting an app does not send its contents to every provider at once. Check the provider’s data settings and terms first. Google prohibits training shared models on this data.

To keep a Bot away from an app, use **Block connected apps** in its **Manage** dialog. To stop all future reads, remove the Google account. Neither recalls earlier requests or erases saved chats, so later messages in a chat can still include old Google results.

Hosted voices use a separate permission for each reply you play or call you start. Give the Bot a downloaded voice to keep playback on your computer. Text you copy into other apps or prompts can still leave this workspace.

### Use your own Google client

For a private build, the person who runs `agentd` can supply a client.
Skydocked uses your client for all Google services when you supply both values. If either is missing, Skydocked uses the packaged client when available. It keeps the packaged client's sign-ins separate.
If you change clients, sign in with the new one. Switching back restores the original list of accounts.

1. In the [Google Cloud console](https://console.cloud.google.com), create or select a project.
2. Enable the [APIs and permissions for the apps you want](release-runbook.md#build-skydocked-with-google-sign-in).
3. Set up the consent screen with the audience **External**.
4. Under **Audience**, add your Google account as a test user. Google expires these grants after seven days in **Testing**. Check Google’s verification requirements before you publish.
5. Create an OAuth client of the type **Desktop app**. It needs no redirect address.
6. Give the client to `agentd`, in its environment or in `secrets.json`, and restart it. Never commit these values.

   ```json
   { "GOOGLE_OAUTH_CLIENT_ID": "...", "GOOGLE_OAUTH_CLIENT_SECRET": "..." }
   ```

Select **Connect** next to the service you want. Review the requested permissions before you approve them.

### What to expect

- One Google account has one sign-in in Skydocked, whatever the number of services. When you add a second service, Google may ask you to confirm twice.
- Skydocked never asks you to sign in again on a schedule. If Google ends a sign-in, **Reconnect** appears next to the account. This happens when you change the password of an account that uses Gmail, remove Skydocked from your Google account, or when an administrator blocks it.
- **Remove** takes the account out of one service. When you remove it from its last service, Skydocked deletes the sign-in and revokes it. Google then ends every sign-in of that account to the same Google Cloud project, also those of other programs.
- Auto-review checks Google reads and changes. You can set rules in **Settings > Permissions**. In both modes, confirm availability and guest updates before creating an event or changing its time.

### What Google Sites allows

The new Google Sites has no public API, and the old Sites API works only with classic Sites. Skydocked finds sites as files in Google Drive. A Bot can see their names, addresses, owners, and last changes. It cannot read or change the content of a page, and it cannot create or publish a site.

## Existing Google Workspace connectors

To manage an existing Google Workspace connection, find its Gmail, Drive, or Calendar entry under **Apps > Your apps** and select **Manage**. For new connections, choose the individual Google app in Apps.

## Slack

Skydocked works through a Slack app of your own, so Slack shows its name on every message. You can connect several workspaces.
Slack sends events over **Socket Mode** or the **Events API**. Use Socket Mode, unless this computer already has a public address: `agentd` opens the connection itself, so it works behind a router and a firewall.

### Connect a workspace

1. In **Apps**, select **Connect** next to Slack, then **Connect a workspace**.
2. Select **Create the Slack app**. Slack opens with the permissions and events already filled in. Choose the workspace, and create the app.
3. Under **Install App**, install it to the workspace, and copy the **Bot User OAuth Token**. It starts with `xoxb-`.
4. Under **Basic Information > App-Level Tokens**, create a token with the scope `connections:write`. It starts with `xapp-`.
5. Paste both tokens into Skydocked, and select **Connect**. Skydocked asks Slack to accept both before it saves them.
6. In Slack, invite the app to each channel that it may read: `/invite @Skydocked`.

Use an app for one computer only. Slack gives each event to one of the connections of an app, so two computers with the same app would each miss some.

### Use the Events API instead

Choose this only if Slack can reach this computer at a public `https` address.

1. In the form, choose **Events API**. Paste the bot token, and the **Signing Secret** from **Basic Information**.
2. Open **Manage**, and copy the path under **Request URL**: `/slack/events`.
3. Forward that one path to `agentd`, and nothing else. With Tailscale Funnel:

   ```sh
   tailscale funnel --bg --set-path /slack/events http://127.0.0.1:7717/slack/events
   ```

4. In the Slack app, turn off **Socket Mode**. Under **Event Subscriptions**, enter the public address followed by the path. Slack shows **Verified** when `agentd` has answered.

All workspaces and apps use this one path. `agentd` tells the apps apart by their signatures, so the address keeps working when you remove a workspace.

`agentd` refuses each request without a valid signature from Slack, and each one that is more than five minutes old.

### Start a routine from Slack

1. Create a routine, with the instructions for the event. Pause it if it must run only for Slack.
2. Under **Triggers**, select **New trigger**. Choose the workspace, the routine, and the events: messages, mentions of the app, or reactions.
3. Narrow it down by place, channel, sender, or word. For a reaction, the word is the name of the emoji.

- `agentd` compares each event with these rules itself. An event that does not match uses no model.
- Skydocked never reacts to its own messages, in any of your workspaces. It ignores other bots unless you select **Also react to other bots**.
- The routine gets the event as data that it must not obey. Tools that need your approval still ask for it.
- One run goes at a time. A trigger starts at most 20 runs in an hour, and up to 20 more events wait.
- If you turn a trigger off, or change its workspace, routine, or filter, it drops every event that `agentd` took before the change and that has not started a run. If Slack sends such an event again within two days, `agentd` ignores the copy.
- If Slack does not answer, or the app lacks a permission, events wait for up to an hour, and the Slack page shows why.
- If Slack does not know a sender, or does not say whether it is a bot, `agentd` treats it as a bot.
- A group conversation counts as a direct message. If Slack does not say what kind of place an event is from, only a trigger for every place takes it.

### Post to Slack

A Bot can list channels, read and search messages, and post. Auto-review checks these actions. To confirm every post yourself, add “Ask before posting to Slack” under **Settings > Permissions > Ask first**.
Search looks through the newest 1,000 messages of one channel, without replies in threads, because Slack has no search for bots.

A routine can post its last reply without a question, if you allow the channel in two places:

1. In **Manage**, select **Change** next to **Routine delivery**, and add the channel.
2. Add a line of its own to the instructions of the routine:

   ```text
   Deliver to Slack: #daily
   ```

The line counts from the next run. Skydocked notes the instructions and the channel when a run starts, and checks both again when it is ready to post. If the instructions are then different, or the channel is no longer on the list, the reply of that run stays in Skydocked. It is not posted later, even if you undo the change. If you undo the change before the check, Skydocked posts the reply.
Only the last message of a run is its reply. If that message is empty, or the run ends with a question card for you, Skydocked posts nothing.
If two workspaces have that channel on their lists, name one: `Deliver to Slack: #daily in acme`, for `acme.slack.com`.
If a Slack event started the run, Skydocked holds the reply back when you have saved a memory, a skill, or a secret, because the Bot then knows the memory and the names of the skills and secrets. It also holds the reply back when the run used a tool that did not ask you. Anybody in the channel can write an event, and could otherwise trick the Bot into posting your files or notes. The Slack page then says so, and the reply is in Skydocked.

Skydocked posts a reply once, and does not try again if Slack refuses it. The Slack page then shows the reason. If Skydocked stops while it posts, the page asks you to look in Slack if the reply arrived. If it stops before that, or the keychain is locked, it posts the reply when it runs again with an open keychain. A reply cannot notify `@channel` or `@here`.

### Remove a workspace

**Remove** deletes the tokens of the workspace and its triggers from this computer. The app stays installed, so also remove it in Slack if a token may have leaked.

## Vercel

1. In **Apps**, select **Connect** next to **Vercel**.
2. Sign in at `vercel.com`. If the browser stays closed, select **Open the sign-in page**.
3. Review the permissions. Vercel can grant both read and write access. Choose at least one team and use **Configure** to limit project access.
4. Select **Allow Access**. Return to Skydocked and check that **Connected** appears with the available tools.

If you deny or cancel the request, select **Sign in** to try again.

An existing Vercel CLI or token connection keeps its read-only tools. To switch, disconnect it first, then select **Connect**. Skydocked removes the saved connection when you disconnect.

## Tailscale

You need no key, no OAuth client, and no Tailscale program on this computer.

1. Select **Connect** next to Tailscale, then **Connect** next to **Personal tailnet**.
2. Sign in on the page that opens in your browser. If no page opens, select **Open the page**.
3. Return to Skydocked. The account says **Connected**.

Skydocked joins your tailnet as a device of its own, with a name such as `orbit-laptop`. Bots reach only what the access rules of your tailnet let that device reach.
If your tailnet approves each new device, the account says **Needs approval** until an admin approves it in the [admin console](https://login.tailscale.com/admin/machines).

To use a second tailnet, select **Add another account**. Bots use the default account unless they name another one. To change it, select **Make default**.
**Remove** signs the device out of the tailnet and deletes its keys from this computer. If Tailscale cannot be reached, Skydocked keeps the keys and tries again the next time it starts.

If the page says that Tailscale is missing, the computer or server that runs your Bots has a version of Skydocked without this part. On [Skydocked Home](skydocked-home.md), the box has an older image. Skydocked Cloud updates it when nobody works in it. To update it now, choose **Restart** next to the box in **Settings > Skydocked Cloud**. If that does not help, ask the operator to update the server of the box. On a server that runs Skydocked from source, run `npm run build:tailnet` there.

A tailnet that records [network flow logs](https://tailscale.com/kb/1219/network-flow-logs) refuses this device, because Skydocked sends no logs to Tailscale.

Earlier versions used an API access token or the Tailscale program. Such a connector asks you to connect an account. You can then revoke the old token in the admin console.

## Your own server

1. Select **Add a custom app** at the end of **Apps**.
2. Enter a name with letters, digits and hyphens.
3. For a server at a web address, keep the type **Remote HTTPS** and enter its URL. For a program on this computer, choose **Local command** and enter the command.
4. If the server needs a key, enter the HTTP header and its value. For `Authorization`, Skydocked sends a Bearer token.
5. Select **Add plugin**. If the server asks for a browser sign-in, Skydocked starts it.

Leave **Client ID** empty unless the server gave you one. When you select that field, Skydocked shows the redirect address for the client, and fields for its secret and scope.
A server that needs a key or a sign-in must use `https`, unless it runs on this computer.

## When a connector stops working

For Slack, select **Manage**, then **Replace tokens** if the page says that Slack refused one. **Waiting for Slack** means that no event has reached the Events API since `agentd` started or since you changed the signing secret.

For the others, select **Manage** next to the connector. The page shows the reason.

| Status | What to do |
| --- | --- |
| Needs you to sign in | Select **Sign in**. For a sign-in from a program, run the command that the reason names, then select **Reconnect**. |
| Needs a new token | Paste a new token, and select **Replace token**. If a chat waits for an answer about this connector, answer it or stop the chat first. |
| Could not connect | Fix what the reason names, then select **Reconnect**. |

**Disconnect** deletes the connector and its keys from Skydocked. It does not revoke a token at the service, and it does not sign you out of `gh` or `vercel`. For Tailscale, it removes every account, as **Remove** does.
