# Set up Google for Skydocked

This page is for the owner of the Google Cloud project. It lists what only you can do at Google, in order. People who use Skydocked do none of this. They select **Connect** and sign in.

Each step links to the Google page behind it, checked on December 28, 2026. The [release runbook](release-runbook.md#build-skydocked-with-google-sign-in) has the full list of APIs and scopes.

## For you and a few test users

1. Open [Audience](https://console.cloud.google.com/auth/audience). Check that the user type is **External** and the publishing status is **Testing**.
2. Under **Test users**, select **Add users**. Enter the Google address of each person, then save. [Google's steps](https://developers.google.com/workspace/guides/configure-oauth-consent) describe the page. You can add [up to 100 people](https://support.google.com/cloud/answer/15549945).
3. In the [API library](https://console.cloud.google.com/apis/library), enable the eight APIs in the runbook table. Google explains how in [Enable APIs](https://developers.google.com/workspace/guides/enable-apis).
4. Open [Data Access](https://console.cloud.google.com/auth/scopes). Select **Add or remove scopes** and add the 12 scopes: `openid`, `email`, and the 10 in the runbook table.
5. Open [Clients](https://console.cloud.google.com/auth/clients). Check that the client has the type **Desktop app** and that its ID matches the GitHub Actions variable `SKYDOCKED_GOOGLE_DESKTOP_CLIENT_ID`. If you replace the client, [create a Desktop app client](https://developers.google.com/workspace/guides/create-credentials) and update that variable, the secret `SKYDOCKED_GOOGLE_DESKTOP_CLIENT_SECRET` and the [two secrets of the Worker](../infra/oauth-broker/README.md#serve-the-google-desktop-client) together.
6. Run the **Package** workflow on GitHub, then give your testers the new package. A package built before you set those two values cannot sign in to Google.

Tell your testers what to expect:

- Google shows an ["unverified app" screen](https://support.google.com/cloud/answer/7454865) before the permissions. They can continue past it.
- Google ends each sign-in [seven days after consent](https://support.google.com/cloud/answer/15549945). Skydocked then shows **Reconnect** next to the account.

### If the weekly reconnect gets in the way

The seven-day limit applies to projects in **Testing**. Google lets an app with [fewer than 100 users](https://support.google.com/cloud/answer/13464323) continue without verification, and those users still see the warning. To use that option, select **Publish app** under **Audience**.

Two things change. Anyone with a Google account can then try to sign in. Google also stops at [100 new users over the life of the project](https://support.google.com/cloud/answer/15549945), and you cannot reset that count. Stay in **Testing** until you are ready to use up part of it.

## For everyone

Gmail reading, Gmail drafts, and Drive metadata are restricted scopes, so Google reviews the app before the warning and the cap go away. Google says the review [can take several weeks](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification).

1. Publish a home page and a privacy policy on a domain that you verified in Google Search Console. Google lists the [requirements for both pages](https://developers.google.com/identity/protocols/oauth2/production-readiness/brand-verification).
2. Finish the public release checks in [Google data review](google-data-review.md#public-release-checks). For each scope, write down why a narrower one would not work.
3. Record the demonstration video. Follow [Record the Google submission](google-data-review.md#record-the-google-submission).
4. Under **Audience**, select **Publish app**. Google asks for this [when the app is ready for verification](https://support.google.com/cloud/answer/13461325). In **Testing**, the next two pages only say that [verification is not required](https://support.google.com/cloud/answer/15549049). Until Google approves the app, new users see the warning and count toward the 100.
5. Open [Branding](https://console.cloud.google.com/auth/branding). Select **Verify Branding**, fix what Google reports, then select **Publish branding** [within seven days](https://support.google.com/cloud/answer/15549049).
6. Open the [Verification Center](https://console.cloud.google.com/auth/verification). Submit the scopes, the reasons, and the video. Google accepts them [only after you publish the branding](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification).
7. Ask Google whether Skydocked needs a security assessment. Google requires one every 12 months for an app that can reach restricted data [from or through a third-party server](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification). Skydocked keeps the sign-in on the user's computer, but shares results with the selected AI provider by default, and Skydocked Home can store chats. Google decides whether that counts.

Request approval again before you ship a new scope. The warning comes back when the app asks for a scope that [differs from the consent screen settings](https://support.google.com/cloud/answer/7454865).
