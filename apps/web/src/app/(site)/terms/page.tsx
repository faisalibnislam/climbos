import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = { title: "Terms of service" };

const LAST_UPDATED = "9 December 2026";

export default function Terms() {
  return (
    <article className="prose-legal mx-auto max-w-2xl px-4 py-14 text-body sm:px-6 lg:py-20">
      <h1 className="text-site-headline">Terms of service</h1>
      <p>Last updated {LAST_UPDATED}.</p>

      <p>
        These terms cover your use of the hosted climbOS service at climbos.app, provided by Space Cherries
        LLC, a Virginia limited liability company, 5242 Elbetee Lane, Alexandria, VA 22312, United States
        (&ldquo;we&rdquo;). By creating an account you agree to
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

      <h2>Outreach and messaging rules</h2>
      <p>
        You are responsible for having a lawful basis for every message you send through climbOS. These rules apply
        whether you send from climbOS&rsquo;s managed mailboxes or your own:
      </p>
      <ul>
        <li>Marketing email, SMS and WhatsApp messages to consumers go only to people who agreed to receive them.</li>
        <li>
          No cold email to consumers or to personal or free-mail addresses (such as Gmail, Outlook.com or Yahoo
          addresses). Cold outreach is for business addresses only, about something relevant to the person&rsquo;s
          role.
        </li>
        <li>
          Follow the laws where you and the recipient are, including PECR and UK/EU GDPR, CAN-SPAM in the United
          States, CASL in Canada and the Spam Act in Australia.
        </li>
        <li>
          Canada and Australia: don&rsquo;t send cold email to contacts there unless they have conspicuously
          published their business email address, have not said they don&rsquo;t want messages, and your message is
          relevant to their role or business.
        </li>
        <li>
          Every message must say who it is from and include your business&rsquo;s postal address. climbOS adds these
          from your business profile and asks for a postal address before outreach can be approved.
        </li>
        <li>
          Honour every unsubscribe and request to stop, straight away and for good. climbOS adds an unsubscribe link
          and keeps a do-not-contact list that every channel checks; don&rsquo;t try to get around it.
        </li>
        <li>
          Don&rsquo;t import purchased or rented lists unless the seller can show the people consented to hear from
          you. When you import a CSV, you must confirm that you have consent or another lawful basis for each
          contact.
        </li>
        <li>
          We may pause sending if bounce or complaint rates show a problem, and will tell you why. Repeated or serious
          breaches can lead to suspension.
        </li>
      </ul>

      <h2>Collecting public business data</h2>
      <ul>
        <li>
          Lead search and enrichment are for finding businesses and people in their work roles. Don&rsquo;t use them
          to build profiles of private individuals.
        </li>
        <li>
          climbOS follows robots.txt when it reads websites. Don&rsquo;t use it to collect data in breach of a
          site&rsquo;s terms, and don&rsquo;t try to get around those limits.
        </li>
        <li>
          You are the controller of the leads you collect. You must tell people where you got their details when the
          law requires it (for example in your first message), and delete them when asked.
        </li>
      </ul>

      <h2>Ads and spending</h2>
      <ul>
        <li>
          Ad spend is charged by the ad platforms to your own account. climbOS stays within the spending limits you
          set and asks before any change that raises spend.
        </li>
        <li>
          For now, don&rsquo;t use climbOS to run ads in special categories: housing, employment, credit or financial
          products, or social issues, elections and politics. Run those directly in the ad platform.
        </li>
        <li>Your ads must follow each ad platform&rsquo;s own policies.</li>
      </ul>

      <h2>Your data</h2>
      <p>
        Your workspace data stays yours. You give us permission to store and process it only to run climbOS for you,
        as described in the{" "}
        <Link href="/privacy" className="underline">
          privacy policy
        </Link>{" "}
        and the data processing terms below. You can ask us to export or delete it at any time.
      </p>

      <h2 id="dpa">Data processing terms</h2>
      <p>
        This section is the data processing agreement between you (the controller) and us (the processor) under
        Article 28 of the UK GDPR and the EU GDPR. It applies whenever we process personal data for you through
        climbOS.
      </p>
      <ul>
        <li>
          <strong>Subject matter:</strong> providing climbOS to you, as described in these terms.
        </li>
        <li>
          <strong>Duration:</strong> for as long as you use climbOS, and then until the data is deleted as described
          below.
        </li>
        <li>
          <strong>Nature and purpose:</strong> storing, organising, enriching, analysing and sending, only to run the
          features you use: lead search and enrichment, contacts and CRM, email and other messages, landing pages and
          forms, reports, ads and social posting.
        </li>
        <li>
          <strong>Types of personal data:</strong> names, work and personal contact details (email, phone, postal
          address), job titles and company details, consent and unsubscribe records, form responses, order and
          customer records from connected stores, message content and activity (deliveries, opens, clicks, replies,
          bounces), and notes you add. You must not put special category data (such as health data) into climbOS.
        </li>
        <li>
          <strong>Categories of data subjects:</strong> your leads and prospects, contacts, customers, form
          respondents, website visitors who submit forms, and your own staff who use climbOS.
        </li>
      </ul>
      <p>We will:</p>
      <ul>
        <li>
          process the data only on your documented instructions, which are these terms and the actions you take or
          approve in climbOS, unless the law requires otherwise (we will tell you first if the law allows);
        </li>
        <li>tell you if we think an instruction breaks data protection law;</li>
        <li>make sure everyone who can access the data is bound to keep it confidential;</li>
        <li>
          keep appropriate technical and organisational security measures, including encryption in transit and at
          rest, encrypted secrets, workspace separation by row-level security, and limited, logged staff access;
        </li>
        <li>
          use only the subprocessors listed in the{" "}
          <Link href="/privacy#subprocessors" className="underline">
            privacy policy
          </Link>
          , under written terms that protect the data at least as well as these. We will give you at least 30
          days&rsquo; notice by email before adding or replacing one. You can object on reasonable data protection
          grounds; if we can&rsquo;t resolve it, you can end your plan and get a refund of any prepaid fees for the
          remaining period. We stay responsible for our subprocessors;
        </li>
        <li>
          help you, as far as we reasonably can, to answer requests from people exercising their rights, and with
          security, breach notifications, data protection impact assessments and consultations with regulators;
        </li>
        <li>
          tell you without undue delay, and within 48 hours where possible, after we become aware of a personal data
          breach affecting your data, with the information you need to meet your own obligations;
        </li>
        <li>
          at the end of the service, at your choice, return the data to you as an export and delete it, within 30
          days of your request or of the account closing, unless the law requires us to keep it. Copies in backups are
          removed as those backups expire;
        </li>
        <li>
          give you the information you need to show that these obligations are met, and allow and contribute to
          reasonable audits, including inspections, by you or an auditor you choose, with reasonable notice and at
          your cost, no more than once a year unless there has been a breach or a regulator asks;
        </li>
        <li>
          transfer data outside the UK or EEA only with the safeguards described in the privacy policy.
        </li>
      </ul>
      <p>
        You are responsible for having a lawful basis for the data you bring into climbOS and the messages you send,
        for the notices you give people, and for the instructions you give us.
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
        We work to keep climbOS available and your data safe, with monitoring and, once enabled, backups, but we
        can&rsquo;t promise it will never be interrupted. Connected services (Google, Microsoft, stores, ad platforms
        and social networks) can change or limit their APIs, which may change what climbOS can do. We may change or
        retire features and will give notice of any change that removes something you pay for.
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
      <p>
        Questions about these terms: legal@climbos.app, or by post to Space Cherries LLC, 5242 Elbetee Lane,
        Alexandria, VA 22312, United States.
      </p>
    </article>
  );
}
