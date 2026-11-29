import type { Metadata } from "next";

export const metadata: Metadata = { title: "Privacy policy" };

const LAST_UPDATED = "29 November 2026";

export default function Privacy() {
  return (
    <article className="prose-legal mx-auto max-w-2xl px-4 py-14 sm:px-6">
      <h1 className="text-3xl">Privacy policy</h1>
      <p>Last updated {LAST_UPDATED}.</p>

      <p>
        This policy explains what climbOS collects, why, who helps us run the service, how long we keep data and how
        you can get it deleted. We have tried to write it plainly. If anything is unclear, email privacy@climbos.app.
      </p>

      <h2>Who we are</h2>
      <p>
        climbOS (&ldquo;we&rdquo;) is a growth and marketing service for businesses, run at climbos.app. Its source code
        is public under the AGPL-3.0 licence, so you can read exactly how your data is handled.
      </p>
      <p>
        Your business is in charge of the data it brings into climbOS, such as its contacts and customers. For that
        data we act on your instructions as a processor. For your own account details we are the controller.
      </p>

      <h2>What we collect</h2>
      <ul>
        <li>
          <strong>Your account.</strong> When you sign in with Google we receive your name, email address and profile
          picture. We use them to sign you in and to show who did what in your workspace.
        </li>
        <li>
          <strong>Your workspace.</strong> The business details you enter (website, what you sell, goals), the plans,
          pages, journeys and other work you create, and the people you invite.
        </li>
        <li>
          <strong>Your contacts and customers.</strong> Leads, contacts, form responses, store orders and feedback that
          you add, import or collect through climbOS, with the consent records that go with them.
        </li>
        <li>
          <strong>Data from services you connect.</strong> For example Google Search Console, Google Analytics, your
          online store or your ad accounts. We only read what you allow when you connect them.
        </li>
        <li>
          <strong>Records of actions.</strong> What was approved, sent or changed, and by whom, in an audit log for
          your workspace.
        </li>
        <li>
          <strong>Technical data.</strong> Server logs and error reports (with cookies, request headers, query
          strings and email addresses removed before they are stored), and the cookies needed to keep you signed in.
          We do not use advertising or tracking cookies.
        </li>
      </ul>

      <h2>How we use it</h2>
      <ul>
        <li>To run the service: site audits, growth plans, reports, forecasts and the actions you approve.</li>
        <li>To send the emails and messages you set up, only to people who agreed to receive them.</li>
        <li>To bill you and keep your credit balance.</li>
        <li>To keep the service secure, prevent abuse and fix problems.</li>
        <li>To tell you about changes to the service or this policy.</li>
      </ul>
      <p>We do not sell your data, and we do not use your data or your customers&rsquo; data for advertising.</p>

      <h2>Google user data</h2>
      <p>If you sign in with Google or connect Google services, climbOS asks for these permissions:</p>
      <ul>
        <li>
          <strong>Sign-in (your name, email address and profile picture):</strong> to create your account and sign
          you in.
        </li>
        <li>
          <strong>Search Console, read only</strong> (<code>webmasters.readonly</code>): to read search clicks,
          impressions, positions and queries for the sites you choose, so climbOS can show your search performance and
          build your growth plan.
        </li>
        <li>
          <strong>Google Analytics, read only</strong> (<code>analytics.readonly</code>): to read visits, sources and
          conversions for the properties you choose, for the same reports and plans.
        </li>
      </ul>
      <p>How we handle this data:</p>
      <ul>
        <li>We only read it. climbOS never changes anything in your Google accounts.</li>
        <li>
          We use it only to provide the features you see in climbOS for your own workspace. We do not use it for
          advertising, we do not sell it, and we do not use it to build or improve general AI models.
        </li>
        <li>
          We share it only with the service providers listed below that host and run climbOS, and only to provide
          those features. When climbOS uses an AI model to explain your numbers, the provider processes the data for
          that request only and does not train on it.
        </li>
        <li>
          People at climbOS do not read it, except with your permission (for example when you ask for support), when
          needed for security or abuse investigations, or when the law requires it.
        </li>
        <li>
          Access tokens are encrypted (AES-256-GCM) before they are stored. You can remove climbOS&rsquo;s access at
          any time in your Google Account at myaccount.google.com/permissions; we then can no longer read anything.
        </li>
      </ul>
      <p>
        climbOS&rsquo;s use and transfer to any other app of information received from Google APIs will adhere to the{" "}
        <a href="https://developers.google.com/terms/api-services-user-data-policy" className="underline">
          Google API Services User Data Policy
        </a>
        , including the Limited Use requirements.
      </p>

      <h2>Who processes data for us</h2>
      <p>These companies host or run parts of climbOS. Each may only use the data to provide its service to us.</p>
      <ul>
        <li>Supabase: database, sign-in and file storage (United States).</li>
        <li>Vercel: website and app hosting (global edge network, functions in the United States).</li>
        <li>Fly.io: background jobs, error tracking and uptime monitoring (United States, and other regions as needed).</li>
        <li>Resend: sending email.</li>
        <li>Polar: payments, invoices and sales tax, as merchant of record.</li>
        <li>
          AI providers, such as Anthropic, OpenAI and Google, reached through the Vercel AI Gateway, for analysis and
          drafting. If you add your own AI key, your requests go to that provider under your own agreement with it.
        </li>
        <li>When you use them: Twilio (SMS) and Meta (WhatsApp).</li>
        <li>Google: sign-in, and the Google services you choose to connect.</li>
      </ul>
      <p>
        Some of these providers are in the United States. Where the law requires it, transfers rely on the providers&rsquo;
        standard contractual clauses or an equivalent safeguard.
      </p>

      <h2>How long we keep data</h2>
      <ul>
        <li>Your account and workspace data: for as long as your account or workspace exists.</li>
        <li>Data imported from connected services: while the connection or workspace exists, or until you ask us to delete it.</li>
        <li>Cached lookups (such as lead searches): up to 7 days.</li>
        <li>Finished background job records: 30 days. Error reports: 30 days.</li>
        <li>Audit log entries: for as long as the workspace exists, so you can see who approved what.</li>
        <li>
          Backups: deleted data can remain in encrypted backups for up to 30 days, after which it is gone. Backups are
          only used to restore the service.
        </li>
        <li>Billing records: as long as tax law requires (usually up to 7 years), kept by Polar and by us.</li>
      </ul>

      <h2>Deleting your data</h2>
      <ul>
        <li>
          To delete your account, a workspace, or data imported from a connected service, email privacy@climbos.app
          from the address you sign in with. We delete it from the live service within 30 days, and it leaves our
          backups within a further 30 days.
        </li>
        <li>You can also ask for a copy of your data, or ask us to correct it.</li>
        <li>
          If you are a contact of a business that uses climbOS, you can unsubscribe with the link in any email, and you
          can ask that business, or us, to delete your details.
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
      <p>Questions or requests about privacy: privacy@climbos.app.</p>
    </article>
  );
}
