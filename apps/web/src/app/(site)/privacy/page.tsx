import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = { title: "Privacy policy" };

const LAST_UPDATED = "9 December 2026";

export default function Privacy() {
  return (
    <article className="prose-legal mx-auto max-w-2xl px-4 py-14 text-body sm:px-6 lg:py-20">
      <h1 className="text-site-headline">Privacy policy</h1>
      <p>Last updated {LAST_UPDATED}.</p>

      <p>
        This policy explains what climbOS collects, why, who helps us run the service, how long we keep data and how
        you can get it deleted. We have tried to write it plainly. If anything is unclear, email privacy@climbos.app.
      </p>

      <h2>Who we are</h2>
      <p>
        climbOS (&ldquo;we&rdquo;) is a growth and marketing service for businesses, run at climbos.app by
        Space Cherries LLC, a Virginia limited liability company, 5242 Elbetee Lane, Alexandria, VA 22312,
        United States. Its source code is public under the
        AGPL-3.0 licence, so you can read exactly how your data is handled.
      </p>

      <h2>Controller and processor</h2>
      <ul>
        <li>
          <strong>We are the controller</strong> for your account data (who you are, how you sign in, billing,
          support conversations, security logs) and for people who contact us directly.
        </li>
        <li>
          <strong>We are a processor</strong> for the data your business brings into climbOS or collects through it:
          leads, contacts, customers, form responses, orders, messages and their results. Your business is the
          controller of that data. We handle it only on your instructions, under the data processing terms in
          our{" "}
          <Link href="/terms#dpa" className="underline">
            terms of service
          </Link>
          .
        </li>
        <li>
          If you are a contact of a business that uses climbOS, that business decides how your data is used, so ask
          it first. You can also write to us, and we will pass your request on and help the business answer it.
        </li>
      </ul>

      <h2>What we collect</h2>
      <ul>
        <li>
          <strong>Your account.</strong> When you sign in with Google we receive your name, email address and profile
          picture. We use them to sign you in and to show who did what in your workspace.
        </li>
        <li>
          <strong>Your workspace.</strong> The business details you enter (website, what you sell, goals, sender name
          and postal address), the plans, pages, journeys and other work you create, and the people you invite.
        </li>
        <li>
          <strong>Your contacts and leads.</strong> Contacts, leads, form responses, store orders and feedback that you
          add, import or collect through climbOS, with the consent and unsubscribe records that go with them.
        </li>
        <li>
          <strong>Public business data.</strong> When you search for leads, climbOS finds businesses in public map
          data (OpenStreetMap) and reads their public websites for contact details, following robots.txt. Paid
          enrichment can add work email addresses and job titles for named people at those businesses.
        </li>
        <li>
          <strong>Message activity.</strong> Whether emails sent through climbOS were delivered, opened, clicked,
          bounced or replied to, and which tracked links were clicked.
        </li>
        <li>
          <strong>Data from services you connect.</strong> For example Google Search Console, Google Analytics, your
          online store, your ad accounts, your social accounts or your mailbox. We only access what you allow when
          you connect them. The exact permissions are listed below.
        </li>
        <li>
          <strong>Records of actions.</strong> What was approved, sent or changed, and by whom, in an audit log for
          your workspace.
        </li>
        <li>
          <strong>Technical data.</strong> Server logs and error reports (with cookies, request headers, query
          strings and email addresses removed before they are stored), and the cookies needed to keep you signed in.
          If you turn on browser notifications, your browser gives us a push address for that device. We do not use
          advertising or tracking cookies.
        </li>
      </ul>

      <h2>How we use it, and our lawful bases</h2>
      <p>Under UK and EU GDPR we rely on these lawful bases for the data we control:</p>
      <ul>
        <li>
          <strong>Contract:</strong> to create your account, run the service you signed up for (site audits, growth
          plans, reports, lead search, messages and the actions you approve), give support and bill you.
        </li>
        <li>
          <strong>Legitimate interests:</strong> to keep climbOS secure, prevent spam and abuse (for example by
          pausing sending when bounce or complaint rates are high, and keeping a shared do-not-contact list), fix
          errors, see which features are used so we can improve them, and tell you about changes to the service. We
          have weighed these interests against your rights and keep the data involved to a minimum.
        </li>
        <li>
          <strong>Consent:</strong> to send you marketing email about climbOS, and for browser notifications. You can
          withdraw consent at any time with the unsubscribe link or in your settings.
        </li>
        <li>
          <strong>Legal obligation:</strong> to keep billing and tax records, and to answer lawful requests from
          authorities.
        </li>
      </ul>
      <p>
        For data we process for your business, your business chooses the lawful basis and is responsible for it
        (for example consent for marketing to consumers, or legitimate interests for relevant business outreach).
      </p>
      <p>We do not sell your data, and we do not use your data or your customers&rsquo; data for advertising.</p>

      <h2>AI features</h2>
      <p>
        AI is included with your credits. When climbOS uses AI to explain your numbers or draft text, the request goes
        either directly to Anthropic or OpenAI, or through the Vercel AI Gateway, which passes it to the model
        provider. Only the data needed for that request is sent. Under their business terms these providers do not
        train their models on it. If your workspace adds its own Anthropic or OpenAI key, requests go to that
        provider under your own agreement with it.
      </p>

      <h2 id="permissions">Permissions climbOS asks for</h2>
      <p>
        Each connection is optional and asks only for what its feature needs. Access tokens are encrypted
        (AES-256-GCM) before they are stored and are decrypted only on our servers when a task runs.
      </p>

      <p>
        <strong>Google</strong>
      </p>
      <ul>
        <li>
          <strong>Sign-in</strong> (<code>openid</code>, <code>email</code>, <code>profile</code>): your name, email
          address and profile picture, to create your account and sign you in.
        </li>
        <li>
          <strong>Search Console, read only</strong> (<code>webmasters.readonly</code>): search clicks, impressions,
          positions and queries for the sites you choose, to show your search performance and build your growth plan.
        </li>
        <li>
          <strong>Google Analytics, read only</strong> (<code>analytics.readonly</code>): visits, sources and
          conversions for the properties you choose, for the same reports and plans.
        </li>
        <li>
          <strong>Google Ads</strong> (<code>adwords</code>): to read your campaigns and results and, only after
          someone in your workspace approves it and within the spending limits you set, to create or change
          campaigns, ads, budgets and keywords.
        </li>
        <li>
          <strong>Gmail, send only</strong> (<code>gmail.send</code>): to send the outreach emails you approve from
          your own Gmail address. It cannot read your mail.
        </li>
        <li>
          <strong>Gmail, metadata</strong> (<code>gmail.metadata</code>): to read the headers (such as From, Subject
          and Date) of the threads climbOS sent, so it can spot replies and bounces and stop follow-ups. It cannot
          read message bodies or attachments.
        </li>
      </ul>

      <p>
        <strong>Microsoft (Outlook and Microsoft 365)</strong>
      </p>
      <ul>
        <li>
          <strong>Account details</strong> (<code>openid</code>, <code>email</code>) and <code>offline_access</code>:
          to know which mailbox you connected and keep the connection working without signing in again.
        </li>
        <li>
          <strong>Send mail</strong> (<code>Mail.Send</code>): to send the outreach emails you approve from your own
          mailbox.
        </li>
        <li>
          <strong>Basic mail details</strong> (<code>Mail.ReadBasic</code>): to see replies and bounces from details
          such as sender, subject and date. It cannot read message bodies, previews or attachments.
        </li>
      </ul>

      <p>
        <strong>Meta (Facebook, Instagram and Threads)</strong>
      </p>
      <ul>
        <li>
          <strong>Meta ads</strong> (<code>ads_management</code>, <code>ads_read</code>,{" "}
          <code>business_management</code>, <code>pages_show_list</code>, <code>pages_read_engagement</code>,{" "}
          <code>pages_manage_ads</code>): to find your ad accounts and Pages, read results, and make the ad changes you
          approve.
        </li>
        <li>
          <strong>Facebook and Instagram posting</strong> (<code>pages_show_list</code>,{" "}
          <code>pages_read_engagement</code>, <code>pages_manage_posts</code>, <code>business_management</code>,{" "}
          <code>instagram_basic</code>, <code>instagram_content_publish</code>): to list your Pages and linked
          Instagram accounts and publish the posts you approve.
        </li>
        <li>
          <strong>Threads</strong> (<code>threads_basic</code>, <code>threads_content_publish</code>): to identify
          your Threads account and publish the posts you approve.
        </li>
      </ul>

      <p>
        <strong>Other networks and tools</strong>
      </p>
      <ul>
        <li>
          <strong>LinkedIn</strong> (<code>openid</code>, <code>profile</code>, <code>w_member_social</code>): your
          name and member id, and permission to publish the posts you approve as you.
        </li>
        <li>
          <strong>X</strong> (<code>tweet.read</code>, <code>tweet.write</code>, <code>users.read</code>,{" "}
          <code>media.write</code>, <code>offline.access</code>): your handle, and permission to publish the posts and
          media you approve, with a refresh token so the connection keeps working.
        </li>
        <li>
          <strong>Bluesky</strong> (<code>atproto</code>, <code>transition:generic</code>): to identify your account
          and publish the posts you approve.
        </li>
        <li>
          <strong>Livoform</strong> (<code>forms:read</code>, <code>responses:read</code>): to read your forms and
          their responses so they can become contacts.
        </li>
        <li>
          <strong>Shopify</strong> (<code>read_orders</code>, <code>read_all_orders</code>, <code>read_products</code>,{" "}
          <code>read_inventory</code>, <code>read_customers</code>), <strong>WooCommerce</strong> (read only) and{" "}
          <strong>Stripe</strong> (the climbOS Stripe App): read access to orders, products and customers for your
          revenue reports. climbOS does not change anything in your store.
        </li>
      </ul>

      <h2>Google user data</h2>
      <ul>
        <li>
          We use data from Google APIs only to provide the climbOS features you see and use in your own workspace. We
          do not use it for advertising, we do not sell it, and we do not use it to build or improve general AI
          models.
        </li>
        <li>
          Gmail data is used only to send the emails you approve and to detect replies and bounces. We do not read
          message bodies and do not use Gmail data for anything else.
        </li>
        <li>
          We share Google user data only with the service providers listed below that host and run climbOS, only to
          provide those features, or when the law requires it.
        </li>
        <li>
          People at climbOS do not read it, except with your permission (for example when you ask for support), when
          needed for security or abuse investigations, or when the law requires it.
        </li>
        <li>
          You can remove climbOS&rsquo;s access at any time by disconnecting in climbOS or in your Google Account at
          myaccount.google.com/permissions. After that we can no longer read anything new.
        </li>
      </ul>
      <p>
        climbOS&rsquo;s use and transfer to any other app of information received from Google APIs will adhere to the{" "}
        <a href="https://developers.google.com/terms/api-services-user-data-policy" className="underline">
          Google API Services User Data Policy
        </a>
        , including the Limited Use requirements.
      </p>

      <h2>Disconnecting a service</h2>
      <p>
        When you disconnect an integration, climbOS stops syncing and can no longer use that connection. Data that was
        already synced (such as past search numbers, orders or contacts) stays in your workspace until you delete it
        or ask us to. You can also revoke access in the other service&rsquo;s own settings.
      </p>

      <h2 id="subprocessors">Who processes data for us</h2>
      <p>
        These companies host or run parts of climbOS. Each may only use the data to provide its service to us. Some
        are used only when you turn on the feature that needs them.
      </p>
      <ul>
        <li>
          <strong>Supabase:</strong> database, sign-in and file storage. All account and workspace data. United States
          (US East).
        </li>
        <li>
          <strong>Vercel:</strong> website and app hosting, and the Vercel AI Gateway. Web requests, and the data sent
          with AI requests. Global edge network, functions in the United States (US East).
        </li>
        <li>
          <strong>Fly.io</strong> (including Tigris object storage): the background worker (lead search, enrichment,
          sending and syncing), error tracking, uptime monitoring and, once enabled, encrypted backups. The workspace
          data those jobs need. United States (US East).
        </li>
        <li>
          <strong>Anthropic and OpenAI:</strong> AI analysis and drafting. The data in each AI request. United States.
        </li>
        <li>
          <strong>Resend:</strong> email delivery and delivery events. Recipient addresses, message content and
          delivery results. United States.
        </li>
        <li>
          <strong>climbOS sending mailboxes:</strong> managed outreach email is sent from mailboxes run by climbOS,
          shown as &ldquo;your sender name via climbOS&rdquo;. Recipient addresses, message content, replies and
          bounces.
        </li>
        <li>
          <strong>Polar:</strong> payments, invoices and sales tax, as merchant of record. Your billing name, email,
          address and payment details.
        </li>
        <li>
          <strong>BetterContact:</strong> paid lead enrichment. A person&rsquo;s name and company domain, to find a
          work email address.
        </li>
        <li>
          <strong>Reacher</strong> (open-source email verification that we host ourselves on Fly.io): the email
          addresses being checked. It asks the recipient&rsquo;s mail server whether the mailbox exists, without
          sending an email.
        </li>
        <li>
          <strong>OpenStreetMap Overpass and Nominatim:</strong> place search and geocoding for lead search. Only the
          place and type of business you search for. Europe.
        </li>
        <li>
          <strong>Google PageSpeed Insights:</strong> site audits. The public web address being audited.
        </li>
        <li>
          <strong>Google APIs and Microsoft Graph:</strong> sign-in and the Google or Microsoft services you connect,
          as listed above.
        </li>
        <li>
          <strong>Meta (Facebook, Instagram, Threads, WhatsApp) and Google Ads:</strong> the ad accounts, Pages and
          messaging you connect. Ad and post content and results, and for WhatsApp the recipient&rsquo;s number and
          message.
        </li>
        <li>
          <strong>LinkedIn, X and Bluesky:</strong> publishing the posts you approve. Post text and media.
        </li>
        <li>
          <strong>Livoform:</strong> importing the forms and responses you connect. Form responses.
        </li>
        <li>
          <strong>Shopify, WooCommerce and Stripe:</strong> reading the store you connect. Orders, products and
          customer details.
        </li>
        <li>
          <strong>Twilio:</strong> SMS, when you use it. Recipient phone numbers and message text. United States.
        </li>
        <li>
          <strong>Browser push services</strong> (Apple, Google or Mozilla, depending on your browser): delivering the
          notifications you turned on. A device push address and the notification text.
        </li>
      </ul>
      <p>We will update this list before we add a new provider that processes personal data.</p>

      <h2>International transfers</h2>
      <p>
        Most of our providers are in the United States. Where UK or EU law requires it, transfers rely on the EU
        standard contractual clauses, the UK International Data Transfer Agreement or UK Addendum, or the
        provider&rsquo;s certification under the EU-US Data Privacy Framework and its UK extension.
      </p>

      <h2>How long we keep data</h2>
      <ul>
        <li>Your account and workspace data: for as long as your account or workspace exists.</li>
        <li>Contacts with no consent record and no activity: removed after 12 months.</li>
        <li>Email events (deliveries, opens, bounces) and link clicks: removed after 13 months.</li>
        <li>Landing page and form submissions: removed after 24 months.</li>
        <li>
          Unsubscribes and do-not-contact entries: kept as hashed records, so people who opted out stay opted out,
          even if their address is imported again.
        </li>
        <li>
          Data synced from connected services: while the workspace exists, or until you delete it. Disconnecting stops
          new syncing but does not delete what was synced.
        </li>
        <li>Cached lookups (such as lead searches): up to 7 days.</li>
        <li>Finished background job records: 30 days. Error reports: 30 days.</li>
        <li>Webhook delivery logs: 30 days, or 90 days for failed deliveries. Read notifications: 180 days.</li>
        <li>Audit log entries: for as long as the workspace exists, so you can see who approved what.</li>
        <li>
          Backups: climbOS keeps its own backups only once they are enabled. Then they are encrypted and kept on a
          rolling schedule (the latest 14 daily, 8 weekly and 12 monthly copies), so deleted data can remain in a
          backup for up to about 12 months. Backups are only used to restore the service, and if we restore one we
          apply past deletion requests again.
        </li>
        <li>Billing records: as long as tax law requires (usually up to 7 years), kept by Polar and by us.</li>
      </ul>

      <h2>Your rights</h2>
      <p>Under UK and EU GDPR you have the right to:</p>
      <ul>
        <li>get a copy of your data, including in a portable format;</li>
        <li>have wrong data corrected;</li>
        <li>have your data deleted;</li>
        <li>restrict how we use it while a question is sorted out;</li>
        <li>
          object to processing based on legitimate interests. You can object to direct marketing at any time, for any
          reason, and we will stop;
        </li>
        <li>withdraw consent at any time, without affecting what was done before;</li>
        <li>
          complain to the UK Information Commissioner&rsquo;s Office (
          <a href="https://ico.org.uk" className="underline">
            ico.org.uk
          </a>
          ) or the data protection authority where you live or work. We would like the chance to put things right
          first.
        </li>
      </ul>
      <p>
        To use these rights, email privacy@climbos.app. Account holders should write from the address they sign in
        with. Others may need to confirm the email address the request is about. We reply within one month.
      </p>
      <ul>
        <li>
          To delete your account, a workspace, or data synced from a connected service, email us. We delete it from
          the live service within 30 days.
        </li>
        <li>
          If you are a contact of a business that uses climbOS, you can unsubscribe with the link in any email, and
          ask that business, or us, to delete your details. When we act on an erasure request we remove the copies
          climbOS holds about you, including enrichment results and message history, and keep only a hashed record so
          you are not contacted or added again.
        </li>
      </ul>

      <h2>Security</h2>
      <p>
        Data is encrypted in transit and at rest. Each workspace&rsquo;s data is kept apart by row-level security in the
        database. Secrets for connected services are encrypted before they are stored. Access by our staff is limited
        and logged.
      </p>

      <h2>Children</h2>
      <p>climbOS is for businesses and is not meant for anyone under 16.</p>

      <h2>Changes</h2>
      <p>
        If we change this policy we will update the date at the top, and tell account owners by email before any
        change that affects how we use their data.
      </p>

      <h2>Contact</h2>
      <p>
        Questions or requests about privacy: privacy@climbos.app, or by post to Space Cherries LLC, 5242
        Elbetee Lane, Alexandria, VA 22312, United States.
      </p>
    </article>
  );
}
