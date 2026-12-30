import Link from "next/link";
import { Legal } from "@/site/legal";
import { meta } from "@/site/seo";

export const metadata = meta("/privacy");

// Every statement here describes what the code does. Change both together: apps/cloud/convex, apps/runner, apps/web/src/server.
export default function Privacy() {
  return (
    <Legal title="Privacy policy" date="30 December 2026">
      <p>This policy explains what climbOS collects, why, who helps us run the service, how long we keep things and how to have them deleted. If anything is unclear, email privacy@climbos.app.</p>

      <h2>Who we are</h2>
      <p>climbOS is a website-testing service run by Space Cherries LLC, a Virginia limited liability company, 5242 Elbetee Lane, Alexandria, VA 22312, United States (“we”). This policy covers climbos.app, the API and the MCP connection.</p>
      <ul>
        <li><strong>We are the controller</strong> for your account: who you are, how you sign in, what you bought and what we write to each other.</li>
        <li><strong>We are a processor</strong> for what your team puts into climbOS or collects with it, such as pictures of the websites you test. Your business decides what to test. We handle that data on your instructions, under the <Link href="/terms#dpa">data processing terms</Link>.</li>
      </ul>

      <h2>What we collect</h2>
      <ul>
        <li><strong>Your account:</strong> name, email address, your password (stored so we can check it but not read it), if you turn on two-factor authentication the secret your authenticator app uses (encrypted) and your recovery codes (stored like the password), and the browsers you are signed in on.</li>
        <li><strong>If you request an invitation:</strong> your email address, and your website and what you want to test if you tell us. We keep it until we have invited you or turned the request down, and for a year at most.</li>
        <li><strong>If you ask for an audit on another website:</strong> some companies let their visitors ask for an audit that climbOS runs. We keep your email address, what you ask us to look at, and your name, company or phone number if that company asks for them. That company decides what happens with them, and we send it the result. We forget who asked after 90 days, and delete files you sent 30 days after the audit.</li>
        <li><strong>Your team:</strong> its name, who belongs to it, their roles and the people you invite.</li>
        <li><strong>Your tests:</strong> the address you test, the task you write, pictures and text of the pages visitors see, what the simulated visitors did and said, the measurements and the report. If a page shows personal data, it can appear in those pictures.</li>
        <li><strong>Works you test:</strong> videos, recordings, songs, books, scripts, articles, ideas and pictures. A video, recording or document is opened in your own browser, and the original file never leaves your computer. We get what your browser makes from it: for a video or recording, small copies, still pictures and measurements of the sound; for a document, its text. We also keep a written description of what is seen and heard.</li>
        <li><strong>Reviews by Marketing critics and the Design council:</strong> the page, text, pictures or prototype link you give them, what you write about your business, and the review. For a task, a guide opens the website and we keep a picture of each step. A Figma or other prototype link is opened as anyone with the link would open it, so its maker sees a visit from our server.</li>
  <li><strong>Your visitors:</strong> the simulated people you write or have written. Don’t describe real people.</li>
        <li><strong>Websites you sign in to for a test:</strong> if you use the sign-in window on climbos.app, the website’s cookies and site data, encrypted, for 90 days or until you remove them. Only your own tests use them. What you type in that window passes through our server to the website and isn’t stored.</li>
        <li><strong>Your branding and connections:</strong> logos and other pictures, font files, company name, the words of your emails, your own domains and sending address, webhook addresses, and API keys, which we store so we can check them but not read them back. If we have turned on an Anthropic key of your own, it is encrypted.</li>
        <li><strong>Accounts your team connects:</strong> if someone in your team connects Gmail, Google Ads or Meta, what we read from it is listed under <a href="#connected-accounts">Connected accounts</a>.</li>
        <li><strong>Money:</strong> the credits you were given or bought, what each test used and what is left. If you buy credits, Polar takes the payment and we never see your card number.</li>
        <li><strong>Records of use:</strong> who did what and when for changes that matter to security or money. Our hosts also keep short-lived technical logs, which can include IP addresses.</li>
      </ul>
      <p>We use two cookies of our own: one keeps you signed in and one remembers light or dark. Signing in with Google or connecting an account sets one more, which only carries that step through and lasts ten minutes at most. Opening a shared page with its password sets one for that page alone, for 12 hours. There are no advertising or analytics cookies on climbos.app.</p>

      <h2>Why we use it</h2>
      <ul>
        <li>To run the service you asked for: sign you in, play tests, write reports, show them to your team, and take payment (contract).</li>
        <li>To keep accounts and the service secure, prevent abuse and fix faults (legitimate interests).</li>
        <li>To keep tax and accounting records (legal obligation).</li>
      </ul>
      <p>We don’t sell personal data, we don’t use it for advertising, and we don’t train AI models with it.</p>

      <h2>How AI is used</h2>
      <p>Claude, made by Anthropic, plays the visitors, the critics and the design council, and writes the report. For each step we send it a picture of the page and a description of the simulated person. For the report we also send text from the pages and a record of the visits. Gender and income are left out of what the visitor is told, so they can’t steer how it behaves. Under Anthropic’s commercial terms, it doesn’t train its models on this data.</p>
      <p>Claude can’t hear or watch. If you test a video or a recording, Google’s AI hears and watches the small copy once and describes it in words, and the visitors read that description. If you give a public YouTube link, Google opens the video itself and we don’t download it. The visitors get the text of a book, script or article part by part. Under Google’s terms for paid services, it doesn’t use this content to improve its products.</p>
      <p>If you connect a chat app, such as Claude or ChatGPT, that app plays the visitor under your own agreement with the company that makes it.</p>

      <h2 id="connected-accounts">Connected accounts</h2>
      <p>If your team connects an account at Google or Meta, climbOS reads from it so you can test an email or an ad you already have, and compare a report with the real numbers. It only reads. It never sends an email, and never changes an ad, a post, a budget or anything else in the account. Google’s permission for Google Ads would allow changes too, but climbOS makes none.</p>
      <ul>
        <li><strong>Gmail:</strong> so you can pick an email, we read the headers of your drafts, your sent emails and every email in your inbox that a search of yours finds, personal ones included. Headers are lines such as the sender, subject and date, and technical ones that show whether an email is a newsletter or a reply. For an email in a conversation, we also read the headers of the other emails in it. We don’t read the text of any of them at this point. You see only emails that can be picked, with their subject, sender and date: your own drafts and sent emails, and newsletters. Your inbox is searched only when you type something to look for.</li>
        <li><strong>An email you pick from Gmail:</strong> we read all of it. Before we store it, we remove the lines that say who it was sent to. Of a newsletter’s unsubscribe line we keep only whether it offered a web address or an email address. Its text stays as it was, with any names and addresses in it. A personal code can also remain where the sender put one: in a link, in their own address or in the reply address. Check it before you share the report.</li>
        <li><strong>Counting replies in Gmail:</strong> if you ask how many people replied to a subject line, we read the headers of every conversation that a search for it in your sent emails finds, and return only counts. Only the person who connected a mailbox can open it in climbOS.</li>
        <li><strong>Google Ads:</strong> the names of your ad accounts and your search ads with the names of their campaigns and ad groups, so you can pick one. For the ad you pick: its text, web address and approval status, and up to 20 keywords of its ad group. For results: impressions, clicks and conversions. We don’t read what you spend.</li>
        <li><strong>Meta:</strong> the names of your ad accounts and your ads. For the ad you pick: its text, pictures, button and link. For results: impressions, clicks and engagements. If you also allow Page posts, we read the names of your Pages, what a Page itself published, and how many views and clicks a post had. We don’t read who commented or what they wrote, or what you spend.</li>
        <li><strong>The account itself:</strong> its name or email address, who connected it and when, and the tokens Google or Meta gives us to read it. We encrypt the tokens ourselves, on top of the encryption of the database, and never show them to anyone.</li>
      </ul>
      <p>Lists of emails and ads are shown to you and not kept. The email or ad you pick becomes part of a test, so it is stored with the test, your team can see it, and it is sent to Anthropic like anything else you test. An email or picture you pick but never test is deleted within about two days. We note which account and ad or email a test came from, so you can ask for its numbers later. Numbers are saved only when you add them to a report, and are then part of that report.</p>
      <p>climbOS’s use of information received from Google APIs follows the <a href="https://developers.google.com/terms/api-services-user-data-policy">Google API Services User Data Policy</a>, including its Limited Use requirements. We don’t use information from a connected account for advertising, sell it, or use it to train AI models.</p>
      <h3 className="mt-6 font-semibold">How to disconnect an account and delete its data</h3>
      <ul>
        <li><strong>In climbOS:</strong> open Settings → Connections and press Disconnect. climbOS stops using the account at once, asks Google or Meta to end its access, and deletes the connection and its tokens within the hour. The same happens when the person who connected it leaves the team, becomes a viewer or deletes their account, and when the team is deleted. Google and Meta end access for a whole account at once. So Gmail and Google Ads of the same Google account disconnect together, and an account also disconnects in any other team that connected it.</li>
        <li><strong>At Google or Meta:</strong> remove climbOS in <a href="https://myaccount.google.com/connections">your Google Account’s third-party connections</a> or in <a href="https://www.facebook.com/settings?tab=business_tools">your Facebook settings, under Business integrations</a>. climbOS finds out the next time it uses the account, and deletes the tokens within the hour after that. The account stays listed in Settings by name, without its tokens, for up to 30 days so your team can see why it stopped. Press Disconnect to remove it sooner. A Meta permission that simply runs out no longer works, but its token can stay stored, encrypted, for about a day more.</li>
        <li><strong>What you already tested:</strong> disconnecting doesn’t delete tests made from an email or ad, or numbers added to a report. Delete the test and both go with it: it disappears at once and is erased for good after 30 days. A number can also be removed from a report on its own, by whoever added it or an admin.</li>
      </ul>
      <p>If you can’t sign in, write to privacy@climbos.app and we will do it for you.</p>

      <h2>Reports you share</h2>
      <p>A shared report can be opened by anyone with its link, including the pictures in it. Turn the link off and it stops working. Search engines are asked not to list shared reports.</p>

      <h2 id="subprocessors">Who processes data for us</h2>
      <ul>
        <li><strong>Convex:</strong> database and file storage, and the server that plays tests which need no browser. Account, team and test data. United States.</li>
        <li><strong>Fly.io:</strong> the browsers that visit the websites, and the server that passes requests to Claude. Test data while a test runs. United States.</li>
        <li><strong>Vercel:</strong> hosts climbos.app, the API and shared reports. The requests you make. Global network, with functions in the United States.</li>
        <li><strong>Anthropic:</strong> plays the visitors and writes reports. The data in each AI request. United States.</li>
        <li><strong>Google, for videos and recordings:</strong> only if you test one. It gets the small copy, or the YouTube link, and nothing about you or your team. We delete the copy there as soon as the description is written, and Google deletes anything left after 48 hours. United States.</li>
        <li><strong>Google, for signing in:</strong> only if you choose to sign in with Google. Google tells us your email address and that it has checked it. We don’t ask for anything else and keep only that address. An account your team connects is separate: see <a href="#connected-accounts">Connected accounts</a>. United States.</li>
        <li><strong>Resend:</strong> sends codes for setting a password, invitations and notices, and the emails your team’s clients get. The email address and the message, and your domain’s name if your team sends from its own address. United States.</li>
        <li><strong>Sentry:</strong> tells us when climbOS breaks. The error, the page or function it happened in, and your browser and its version. We remove email addresses, phone numbers, typed text and link details first, and don’t have IP addresses stored. No screen recordings. United States.</li>
        <li><strong>Cloudflare Turnstile:</strong> tells a person from a script when a code or an invitation is asked for. It gets your IP address and signals from your browser, and may set a cookie of its own for that. United States.</li>
          <li><strong>Cloudflare’s DNS service:</strong> only if your team sends emails from its own address. We ask it whether the records at your domain are there. The domain’s name and nothing else.</li>
        <li><strong>Polar:</strong> sells the credits as merchant of record, and gets nothing unless you buy some. Your billing name, email, address and payment details.</li>
      </ul>
      <p>We will update this list before a new company processes personal data for us.</p>

      <h2>Transfers between countries</h2>
      <p>Most of these companies are in the United States. Where UK or EU law requires it, transfers rely on the EU standard contractual clauses, the UK addendum to them, or the company’s certification under the EU-US Data Privacy Framework and its UK extension.</p>

      <h2>How long we keep it</h2>
      <ul>
        <li>Your account, team and reports: until you delete them.</li>
        <li>Works you test: the text, the small copies, the description and pictures the report doesn’t show are deleted 30 days after the test, or at once when you press Delete files. The report keeps short quotes, the pictures it shows and, for a name, an idea or a product, the title and words you typed for it, until you delete the test.</li>
        <li>Reviews by Marketing critics and the Design council, with their pictures: until someone on your team deletes the review or its project.</li>
<li>A copy of a website’s pages that your team saves for a test: 30 days. It goes sooner when a newer copy takes its place or the website’s project is deleted. The report made from it stays.</li>
        <li>Access a website’s owner gives climbOS: until someone on your team removes it or deletes the website’s project. We store it encrypted and send it to that one website only.</li>
        <li>Your team’s logos, pictures and fonts: until you replace or remove them. A PDF somebody downloads from a shared page: about a day.</li>
          <li>Files sent with an audit request from another website: 30 days after the audit, or after the request if it never starts. One that no request used goes after about a day.</li>
        <li>A deleted test or team: erased for good after 30 days.</li>
        <li>A connected account: until someone disconnects it, then deleted within the hour. One that Google or Meta ended stays listed, without its tokens, for up to 30 days.</li>
        <li>Codes for setting a password: 10 minutes, then removed within hours. Webhook deliveries: 30 days.</li>
        <li>The record of security and money changes: 400 days.</li>
        <li>Billing records: as long as tax law requires, kept by Polar and by us.</li>
      </ul>

      <h2>Your rights</h2>
      <p>Under UK and EU data protection law you can ask for a copy of your data, have it corrected or deleted, restrict or object to how we use it, and take it elsewhere. You can delete tests, teams and your account yourself in Settings. For anything else, write to privacy@climbos.app from the address you sign in with. We reply within one month.</p>
      <p>You can also complain to the UK Information Commissioner’s Office (<a href="https://ico.org.uk">ico.org.uk</a>) or to the authority where you live. We’d like the chance to put things right first.</p>

      <h2>Security</h2>
      <p>Data is encrypted on its way and where it is stored. People sign in with a password or Google, and can add two-factor authentication with an authenticator app in Settings. Authenticator secrets, Anthropic keys and the tokens of connected accounts are encrypted a second time by us. Our own access is limited and recorded.</p>

      <h2>Children</h2>
      <p>climbOS is for businesses and isn’t meant for anyone under 18.</p>

      <h2>Changes and contact</h2>
      <p>If we change this policy we will update the date at the top, and email account owners before a change that affects how we use their data. Write to privacy@climbos.app, or by post to Space Cherries LLC, 5242 Elbetee Lane, Alexandria, VA 22312, United States.</p>
    </Legal>
  );
}
