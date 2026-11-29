import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = { title: "Terms of service" };

const LAST_UPDATED = "29 November 2026";

export default function Terms() {
  return (
    <article className="prose-legal mx-auto max-w-2xl px-4 py-14 sm:px-6">
      <h1 className="text-3xl">Terms of service</h1>
      <p>Last updated {LAST_UPDATED}.</p>

      <p>
        These terms cover your use of the hosted climbOS service at climbos.app. By creating an account you agree to
        them. If you use climbOS for a business, you agree on behalf of that business.
      </p>

      <h2>Using climbOS</h2>
      <ul>
        <li>climbOS is for businesses. You must be at least 18 and able to agree to these terms.</li>
        <li>Keep your Google account secure; you are responsible for what happens in your workspaces.</li>
        <li>
          You must have the right to connect the accounts and add the data you bring in, and to contact the people you
          message through climbOS.
        </li>
        <li>
          Don&rsquo;t use climbOS for anything illegal, for spam, to harass people, to break other services&rsquo;
          rules, or to attack or overload the service.
        </li>
      </ul>

      <h2>Your approval</h2>
      <p>
        climbOS prepares emails, posts, ad changes and other actions, but sends or changes nothing outside climbOS until
        someone in your workspace with permission approves it. You are responsible for what you approve, and for
        checking that suggestions, AI-written text and forecasts are right for your business. Forecasts and
        suggestions are estimates, not promises.
      </p>

      <h2>Messaging and outreach</h2>
      <ul>
        <li>Marketing email, SMS and WhatsApp messages go only to people who agreed to receive them.</li>
        <li>
          Business outreach must follow the laws where you and the recipient are (such as CAN-SPAM, PECR, GDPR and
          CASL), and must honour every request to stop.
        </li>
        <li>We may pause sending if bounce or complaint rates show a problem, and will tell you why.</li>
      </ul>

      <h2>Ads and spending</h2>
      <p>
        Ad spend is charged by the ad platforms to your own account. climbOS stays within the spending limits you set
        and asks before any change that raises spend.
      </p>

      <h2>Your data</h2>
      <p>
        Your workspace data stays yours. You give us permission to store and process it only to run climbOS for you,
        as described in the <Link href="/privacy" className="underline">privacy policy</Link>. You can ask us to
        export or delete it at any time.
      </p>

      <h2>Plans, credits and billing</h2>
      <ul>
        <li>Plans include monthly credits for AI work and paid data. Unused monthly credits do not roll over unless the plan says so.</li>
        <li>Polar handles payments as merchant of record, including invoices and sales tax.</li>
        <li>Plans renew until you cancel. When you cancel, your plan stays active until the end of the period you paid for.</li>
        <li>We will give at least 30 days&rsquo; notice by email before a price change affects you.</li>
      </ul>

      <h2>Service changes and availability</h2>
      <p>
        We work to keep climbOS available and your data safe, with backups and monitoring, but we can&rsquo;t promise
        it will never be interrupted. Connected services (Google, stores, ad platforms) can change or limit their APIs,
        which may change what climbOS can do. We may change or retire features and will give notice of any change that
        removes something you pay for.
      </p>

      <h2>Suspension and closing your account</h2>
      <p>
        You can stop using climbOS and ask us to delete your account at any time. We may suspend or close an account
        that breaks these terms, puts others at risk or doesn&rsquo;t pay, and will tell you why unless the law or
        safety stops us.
      </p>

      <h2>Liability</h2>
      <p>
        climbOS is provided as is. To the extent the law allows, we are not liable for indirect or consequential losses
        (such as lost profit or lost data that a backup could have restored), and our total liability for any claim is
        limited to what you paid us in the 12 months before it. Nothing in these terms limits liability that the law
        does not allow to be limited.
      </p>

      <h2>Open source</h2>
      <p>
        The climbOS source code is available under the AGPL-3.0 licence. That licence governs the code; these terms
        govern the hosted service. The climbOS name and logo are not covered by the code licence.
      </p>

      <h2>Changes to these terms</h2>
      <p>
        If we change these terms we will update the date at the top and email account owners about important changes
        before they take effect. Using climbOS after that means you accept the new terms.
      </p>

      <h2>Contact</h2>
      <p>Questions about these terms: legal@climbos.app.</p>
    </article>
  );
}
