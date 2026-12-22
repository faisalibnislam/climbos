# Connecting Gmail, Google Ads and Meta: the owner's steps

climbOS can read emails and ads from accounts a team connects. It only reads. Google and Meta each need an app registered in your name first, and that is what this guide sets up. Until you finish it, the connections stay hidden and everything else works as usual.

You can do Google without Meta, or Meta without Google. Neither charges for this.

**Your keys.** Each provider gives you an ID and a secret. You paste them yourself, straight from the provider's page into climbOS's cloud settings. Never put them in a chat, an email, a screenshot or a file, and nobody working on climbOS will ask you for them.

**About the names of buttons.** Google's and Meta's public help pages were checked on 22 December 2026. The consoles themselves need your sign-in, so nobody has clicked through them for this guide. A step marked **(not confirmed)** uses a name we couldn't find in those pages. If a screen looks different, look for the closest name, and stop and ask if you're unsure.

## The order

1. Register with Google, Meta or both.
2. Put the keys into the cloud's settings.
3. Turn on the switch in climbOS under Admin → Connections.

The switch can't be turned on before the keys are there.

## Decide first

- **Is everyone who will connect a Google account in one Google Workspace?** If so, choose **Internal** in step 6 of the Google part. People see no warning, and there is no limit on how many can connect. If not, choose **External**. People then see a warning that Google hasn't verified this app, and at most 100 Google accounts can ever connect. That number can't be reset.
- **Do you want Gmail?** It is the most sensitive of the three. You can leave its switch off and use Google Ads only.
- **Is Meta worth the upkeep?** Everyone who connects needs a role on your Meta app, and should expect to connect again about every 60 days.
- **Do you want Page posts?** They need three more permissions at Meta. You can add them later.

## What climbOS asks permission for

| Account | Permission | What it is for |
| --- | --- | --- |
| Gmail and Google Ads | `openid`, `email` | Knowing which Google account was connected |
| Gmail | `https://www.googleapis.com/auth/gmail.readonly` | Reading emails |
| Google Ads | `https://www.googleapis.com/auth/adwords` | Reading ads and their numbers. Google has no read-only version, so its screen also mentions managing campaigns. climbOS never changes any. |
| Meta | `ads_read` | Reading ads and their numbers |
| Meta, only with Page posts | `pages_show_list`, `pages_read_engagement`, `read_insights` | Listing your Pages, reading their posts and the posts' numbers |

## Google

### Make the project

1. Open [console.cloud.google.com/projectcreate](https://console.cloud.google.com/projectcreate) and sign in. For Internal, use an account in your Workspace.
2. Name the project `climbOS connections`. Don't reuse `climbOS Desktop`: that one runs "Sign in with Google", and a problem here must not lock people out of climbOS.
3. For Internal, check that the organization shown is your Workspace. **(not confirmed)**
4. Press **Create**. You should see the new project's name at the top of the page. Check it is there before every step below.

### Say who can use it

5. Open the menu, then **Google Auth platform**, then **Branding**. Press **Get Started**.
6. Fill in what it asks for:
   - App name: `climbOS`
   - User support email: yours
   - Audience: **Internal** or **External**, as you decided above. Don't choose Personal: it only works for your own account and can't be changed later.
   - Contact email: yours
7. Tick the agreement, press **Continue**, then **Create**. You should now see Branding, Audience, Data Access and Clients in the menu.
8. On **Branding**, add `climbos.app` under **Authorized domains**.
9. Under **App domain**, enter `https://climbos.app` as the home page and `https://climbos.app/privacy` as the privacy policy. Save.
10. External only: open **Audience** and press **Publish app**. The status should now say **In production**. Don't leave it on Testing, because every connection would then stop after 7 days.
11. External only: Google may invite you to verify the app. You don't need to for fewer than 100 people.

### Choose the permissions

12. Open the menu, then the API Library. Search for **Gmail API**, open it and press **Enable**. Skip this if you don't want Gmail.
13. Do the same for **Google Ads API**.
14. Go back to **Google Auth platform**, open **Data Access** and press **Add or Remove Scopes**.
15. Tick `gmail.readonly` (if you want Gmail) and `adwords`. If one isn't in the list, paste its full address from the table above into the box for adding scopes by hand. **(box not confirmed)**
16. Press **Save**. You should see the permissions you chose listed on the page.

### Make the keys

Have two browser tabs open: this one, and the cloud's settings from [Put the keys into the cloud](#put-the-keys-into-the-cloud). Google shows the secret only once.

17. Open **Clients** and press **Create client**.
18. Choose **Web application** and name it `climbOS`.
19. Under **Authorized redirect URIs**, add this address exactly:

    ```
    https://climbos.app/link/google/back
    ```

    The same address, with a Copy button, is in climbOS under Admin → Connections.
20. Press **Create**. Google shows a client ID and a client secret.
21. Copy each one into the cloud's settings now. Don't use the download button: it saves the secret in a file.

If you lose the secret, add a new one to the same client and replace the old one in the cloud's settings.

### Ask to read real Google Ads accounts

A new project can only read Google's test accounts.

22. In the Cloud console, open the **Google Ads API Overview** page for this project. Its access level should say **Test**.
23. Open **Upgrade access level**. The next level should say **Explorer**.
24. Press **Apply for access**.
25. Refresh the page after a while, and check your email. Google says this review is usually automatic. You are done when the level says **Explorer**.

Until then, climbOS says "Google hasn't approved climbOS to read real Google Ads accounts yet." You can skip Basic and Standard access: climbOS stays under Explorer's daily limit by itself.

## Meta

### Make the app

1. Open [developers.facebook.com](https://developers.facebook.com) and sign in with your own Facebook account. If you have never used it, press **Get Started** and follow the four steps.
2. Open [developers.facebook.com/apps/creation](https://developers.facebook.com/apps/creation/).
3. Name the app `climbOS connections`, enter your email and press **Next**.
4. Under use cases, choose **Measure ad performance data with Marketing API**. For Page posts, also choose **Manage everything on your Page**. If it is greyed out, continue without it and ask before going further with Page posts. Press **Next**.
5. When asked about a business portfolio, choose **I don't want to connect a business portfolio yet**. With a portfolio connected, you would manage people's roles in Business Manager instead of the way this guide describes.
6. Press **Next** through the requirements, then **Go to dashboard**. You should see your new app's dashboard.

Meta adds some permissions to these use cases by itself, such as `ads_management`. climbOS doesn't ask people for them.

### Set it up

7. In the menu on the left, open **Use cases** and customize the ads one. Check that `ads_read` is on the list.
8. For Page posts, customize **Manage everything on your Page**. Press **Add** next to `pages_read_engagement` and `read_insights`. `pages_show_list` should be there already.
9. In the menu on the left, open **Facebook Login for Business**, then **Settings**. If it isn't there, look for it under **Add Products** and press **Set Up**.
10. In **Valid OAuth Redirect URIs**, paste this address exactly:

    ```
    https://climbos.app/link/meta/back
    ```

11. Save. **Check URI** on the same page should accept the address.
12. Open **App settings**, then **Basic**.
13. Enter `https://climbos.app/privacy` as the **Privacy Policy URL**.
14. Under **User data deletion**, choose the option for instructions **(not confirmed)** and enter:

    ```
    https://climbos.app/privacy#connected-accounts
    ```

15. Save.
16. On the same page, copy the **App ID** and the **App secret** into the cloud's settings, as described below. You may have to press **Show** and enter your Facebook password to see the secret. **(not confirmed)**
17. Leave the app in **Development mode**. Don't press Publish or switch it to Live. You don't need App Review or Business Verification while it stays there.

Only people with a role on the app can connect their Meta account. You already have one, because you made the app. The others get theirs at the end, under [Give people a role](#give-people-a-role).

## Put the keys into the cloud

1. Open [dashboard.convex.dev](https://dashboard.convex.dev) and sign in.
2. Open the project **climbos-cloud**.
3. Choose its **Production** deployment. Its name is `dynamic-jellyfish-88`. Check the name before you paste anything.
4. Open **Settings**, then **Environment Variables**.
5. Add the settings you need, one by one. Copy the names exactly:

   | Name | What to paste |
   | --- | --- |
   | `CONNECT_GOOGLE_ID` | Google's client ID |
   | `CONNECT_GOOGLE_SECRET` | Google's client secret |
   | `CONNECT_META_ID` | Meta's App ID |
   | `CONNECT_META_SECRET` | Meta's App secret |

6. Save. **(name of the button not confirmed)**
7. In climbOS, open **Admin → Connections**. Under Keys it should say **Google keys: found**, **Meta keys: found**, or both. If it says missing, compare the names letter by letter, and check that both the ID and the secret are there.

Don't put these in Vercel. Never add a setting called `CONNECT_FAKE` to production: it is for testing with pretend accounts, and the release check fails when it finds it.

## Switch it on and check it

The switches count for every team on climbOS, so check each kind yourself before you tell anyone. Only a team's owner and admins can connect an account.

### Google Ads

1. In **Admin → Connections**, turn on **Google Ads**. climbOS may ask for a code from your authenticator app.
2. Open **Settings → Connections** and press **Connect** under Google Ads.
3. Choose the Google account you open Google Ads with. If you see "Google hasn't verified this app", read [What the warning means](#what-the-warning-means).
4. Leave the Google Ads permission ticked and continue. You should come back to climbOS and see "Google Ads is connected."
5. Start a new test, choose **Search ad** and press **From Google Ads**. Choose an ad. Its text should appear in the form. You don't have to start the test.
6. Open a finished search ad report and press **Get from Google Ads**. Compare the numbers with the ones in Google Ads for the same dates. Press **Add** only if they belong to that report.

climbOS reads Google Ads without a separate "developer token". Google's documentation says one is no longer needed and that access now belongs to the Cloud project. Nobody has tried this with a real account yet, so step 5 is the first test. If it fails, open **Admin → Connections**, look at **Last errors** under Google Ads and report the code there. These two say the most:

- `CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION`: the project isn't on Explorer yet. See [Ask to read real Google Ads accounts](#ask-to-read-real-google-ads-accounts). If its page already says Explorer, report it.
- Any code that starts with `DEVELOPER_TOKEN`: Google wants a token after all. Turn the switch off and report it.

### Gmail

1. Turn on **Gmail** in **Admin → Connections**.
2. Connect it in **Settings → Connections**. You should see "Gmail is connected."
3. Start a new test, choose **Newsletter** or **Cold email** and press **From Gmail**. Choose an email you sent. It should appear in the form.

### Meta

1. Turn on **Meta** in **Admin → Connections**.
2. In **Settings → Connections**, tick **Page posts too** if you want Page posts, and press **Connect** under Meta.
3. Say yes to what Meta asks. You should see "Meta is connected."
4. Start a new test, choose **Social ad** and press **From Meta**. Choose an ad. Its text and picture should appear in the form.
5. Open a finished social ad report and press **Get from Meta**. Compare the numbers with Meta Ads Manager.

If Meta's window shows an error about a "configuration" instead of asking for permission, stop, turn the switch off and report the message. Meta now recommends a different way to ask, and we couldn't confirm that ours works with every new app.

### The visitor's post check

Do this before anyone else gets a role on the Meta app. climbOS must only offer posts the Page itself published, never what a visitor wrote.

1. Pick a Page of yours that has a post written by a visitor. If none has, ask someone to write one on your Page.
2. Connect Meta with **Page posts too** ticked.
3. Start a new test, choose **Social post**, press **From Meta**, choose **Page posts** and then that Page.
4. Look through the list, pressing **More** until it ends. The Page's own posts should be there. The visitor's post should not.
5. If you see the visitor's post, turn **Meta** off in **Admin → Connections**, disconnect the account in **Settings → Connections**, and report it. Don't give anyone else a role until it is fixed.

### Give people a role

If you use Page posts, finish the visitor's post check first.

1. Open your app at [developers.facebook.com/apps](https://developers.facebook.com/apps/), then **App roles**, then **Roles**, and press **Add People**.
2. Add each person who will connect, as **Developer**. They first need a Meta developer account of their own, from **Get Started** at developers.facebook.com. **Tester** gives them less access to your app, and Meta's pages say it works for ordinary Facebook users too.
3. Ask each person to accept the invitation. They should find it in their Meta developer account. **(not confirmed)** They can't connect until they accept.

## What the warning means

With an External app, Google shows "Google hasn't verified this app" the first time someone connects. It means Google hasn't reviewed the app. Here the app is yours, so you can continue: press **Advanced**, then **Go to climbOS (unsafe)**. The link may show `climbos.app` instead of the name.

Tell people to expect it, and to continue only when they came from climbOS's own Connect button.

To remove the warning, or to go past 100 accounts, Google has to verify the app. For Gmail that also means a security assessment every year by an outside company. Ask before you start that.

## Keeping it working

- **Meta connections last about 60 days.** climbOS asks Meta for more time during the last week, but we couldn't confirm that Meta grants it. During the last 5 days, **Settings → Connections** says when it ends. Press **Connect again** there.
- **Disconnecting:** press **Disconnect** in **Settings → Connections**. Gmail and Google Ads of the same Google account end together, and so does the same account in any other team.
- **Turning a switch off** hides that kind of account and stops climbOS using it. It doesn't delete what is connected. For that, each account has to be disconnected.
- **When something fails,** look at **Last errors** in **Admin → Connections**. It shows a short code and a time, which are safe to pass on.

| What you see | What to do |
| --- | --- |
| `redirect_uri_mismatch` at Google | Compare the redirect address with the one in Admin → Connections. Google says a change can take from 5 minutes to a few hours. |
| "That Google account has no Google Ads." | Connect the Google account you open Google Ads with. |
| "climbOS wasn't given permission to read that." | Connect again and leave the box ticked. |
| Google connections stop after 7 days | The app is still on Testing. Do step 10 of the Google part, then connect again. |
| Meta says the app isn't available | That person has no role on the app yet, or hasn't accepted it. |

## Where this comes from

All read on 22 December 2026.

- Google: [who can use the app](https://support.google.com/cloud/answer/15549945), [setting up the consent screen](https://developers.google.com/workspace/guides/configure-oauth-consent), [Branding](https://support.google.com/cloud/answer/15549049), [clients and secrets](https://support.google.com/cloud/answer/15549257), [when verification isn't needed](https://support.google.com/cloud/answer/13464323), [Google Ads access levels](https://developers.google.com/google-ads/api/docs/api-policy/access-levels), [developer tokens](https://developers.google.com/google-ads/api/docs/api-policy/developer-token)
- Meta: [creating an app](https://developers.facebook.com/documentation/development/create-an-app), [the Marketing API use cases](https://developers.facebook.com/documentation/development/create-an-app/marketing-api-use-cases.md), [the Pages use case](https://developers.facebook.com/documentation/development/create-an-app/pages-use-case), [app roles](https://developers.facebook.com/documentation/development/build-and-test/app-roles), [app modes](https://developers.facebook.com/documentation/development/build-and-test/app-modes), [Facebook Login for Business](https://developers.facebook.com/documentation/facebook-login/facebook-login-for-business), [long-lived tokens](https://developers.facebook.com/docs/facebook-login/guides/access-tokens/get-long-lived)
- Convex: [deployment settings](https://docs.convex.dev/dashboard/deployments/deployment-settings)
