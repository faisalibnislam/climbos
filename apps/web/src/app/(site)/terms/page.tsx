import Link from "next/link";
import { Legal } from "@/site/legal";
import { meta } from "@/site/seo";

export const metadata = meta("/terms");

export default function Terms() {
  return (
    <Legal title="Terms of service" date="28 December 2026">
      <p>These terms cover climbos.app, the API and the MCP connection, provided by Space Cherries LLC, a Virginia limited liability company, 5242 Elbetee Lane, Alexandria, VA 22312, United States (“we”). By creating an account you agree to them. If you use climbOS for a business, you agree on its behalf.</p>

      <h2>Your account</h2>
      <ul>
        <li>You must be at least 18 and able to agree to these terms.</li>
        <li>Keep your password safe, and your authenticator app and recovery codes if you use two-factor authentication. You are responsible for what happens in your account and with your API keys.</li>
        <li>The owner of a team decides who is in it and can see its reports, its balance and its members.</li>
      </ul>

      <h2 id="websites">Websites you may test</h2>
      <ul>
        <li>Test websites that you own, that you work on, or that you have permission to test. Reading a public page as an ordinary visitor would is fine where that site’s terms allow it.</li>
        <li>Don’t use climbOS to get around a login, a paywall or bot protection, to copy a site’s content, to overload a site or to look for security holes in someone else’s.</li>
        <li>Don’t use it for anything illegal, and don’t use simulated visitors as reviews, testimonials or evidence of what real customers said.</li>
      </ul>
      <p>climbOS stops its visitors before they send a form, buy or sign up. No such check is perfect, so don’t test a page where one wrong click would do real harm.</p>

      <h2 id="works">Videos, music, writing and ideas you may test</h2>
      <ul>
        <li>Test works that you made, or that you have permission to test. They stay yours, and we get no right to use or publish them.</li>
        <li>A public YouTube link may be of someone else’s video if you only want to learn from it. Don’t pass its report off as that person’s, or as what real viewers said.</li>
        <li>Some works can’t be tested, because the AI companies we use decline them. If that happens the test stops, and the credits it hadn’t used come back.</li>
      </ul>

      <h2>What reports are</h2>
      <p>Visitors are simulated by AI. They find problems well, but they can be wrong, miss things or describe something that isn’t there. They don’t show how many real people will buy, sign up, watch or listen. Visitors read a description of sound and moving pictures, so a report can’t judge how something was recorded or mixed. Check important decisions with real people.</p>
      <p>Reports belong to you. If you send one under your own brand, don’t tell people that its visitors were real.</p>

      <h2 id="credit">Credits and payment</h2>
      <ul>
        <li>Credits may not be on sale for every account yet. We may give a team credits, or pay for its tests ourselves, and can stop doing so. What follows about buying applies once credits are on sale.</li>
        <li>Tests are paid for with credits, which you buy in packages. A package is a one-time purchase, not a subscription. Each test takes credits as it runs. You see an estimate before you start, and the test shows what it took. A test can take more or less than the estimate, up to the limit you set.</li>
        <li>While a test runs we set some credits aside. What isn’t used goes back to your balance.</li>
        <li>If a test fails because of a fault of ours, write to us and we will return the credits it used.</li>
        <li>Credits can be used only for climbOS. They aren’t money, can’t be exchanged for money except where the law requires a refund, and can’t be moved to another team. When a purchase is refunded, we take back the credits it brought, or the same share of them for a part refund.</li>
        <li>Polar sells the credits as merchant of record and handles payment, invoices, sales tax and refunds. Its terms apply to the purchase.</li>
        <li>We may change the rate for future tests. We will give owners at least 30 days’ notice by email before a price increase.</li>
      </ul>

      <h2>Your data and your brand</h2>
      <p>What you put into climbOS and the reports it makes stay yours. You let us store, process and show them only to run the service for you. Use a logo, name or domain only if you have the right to it.</p>

      <h2 id="dpa">Data processing terms</h2>
      <p>This section is the data processing agreement between you (the controller) and us (the processor) under Article 28 of the UK GDPR and the EU GDPR. It applies whenever we process personal data for you through climbOS.</p>
      <ul>
        <li><strong>Subject and purpose:</strong> visiting the websites you choose, storing what was on screen, handling the works you upload, and writing, keeping and sharing reports about them.</li>
        <li><strong>Duration:</strong> while you use climbOS, and then until the data is deleted as described below.</li>
        <li><strong>Types of data and people:</strong> any personal data in the pages and works you test, such as names, photos and contact details of the people shown or heard there, and the details of the people on your team. Don’t test pages that show special category data, such as health records.</li>
      </ul>
      <p>We will:</p>
      <ul>
        <li>process the data only on your documented instructions, which are these terms and what you do in climbOS, unless the law requires otherwise, and tell you if we think an instruction breaks data protection law;</li>
        <li>make sure everyone who can access the data keeps it confidential;</li>
        <li>keep appropriate security measures, including encryption, sign-in with a second factor, separation of teams, and limited, recorded staff access;</li>
        <li>use only the companies listed in the <Link href="/privacy#subprocessors">privacy policy</Link>, under written terms that protect the data at least as well as these, and stay responsible for them. We will give you 30 days’ notice by email before adding or replacing one. If you object on reasonable grounds and we can’t resolve it, you can close your account and have your unused credits refunded;</li>
        <li>help you, as far as we reasonably can, with requests from people exercising their rights, and with security, breach notices, impact assessments and regulators;</li>
        <li>tell you without undue delay, and within 48 hours where possible, after we learn of a personal data breach that affects your data;</li>
        <li>delete the data within 30 days of you deleting it or closing the account, unless the law requires us to keep it. You can export reports before then;</li>
        <li>give you the information you need to show these obligations are met, and allow reasonable audits with notice and at your cost, no more than once a year unless there has been a breach or a regulator asks;</li>
        <li>transfer data outside the UK or EEA only with the safeguards described in the privacy policy.</li>
      </ul>
      <p>You are responsible for having a lawful basis for the data on the pages you test and for the instructions you give us.</p>

      <h2 id="api">API, webhooks and connected apps</h2>
      <p>You may build climbOS into your own service and show its reports to your customers. Keep your keys secret, stay within the published limits, and don’t resell bare access to the API. An app you connect acts for you and uses your team’s credits.</p>

      <h2>Availability and changes</h2>
      <p>We work to keep climbOS available, but can’t promise it will never be interrupted. It depends on other companies, including Anthropic, whose models and prices can change. We may change or retire features and will tell you before removing something you have paid for.</p>

      <h2>Closing your account</h2>
      <p>You can delete your account in Settings at any time. We may suspend or close an account that breaks these terms, puts others at risk or owes us money. We will tell you why unless the law or safety stops us.</p>

      <h2>Liability</h2>
      <p>climbOS is provided as is. To the extent the law allows, we are not liable for indirect or consequential losses, such as lost profit, and our total liability for any claim is limited to what you paid us in the 12 months before it. Nothing in these terms limits liability that the law does not allow to be limited.</p>

      <h2>Changes to these terms, and contact</h2>
      <p>If we change these terms we will update the date at the top and email account owners about important changes before they take effect. Questions: legal@climbos.app, or by post to Space Cherries LLC, 5242 Elbetee Lane, Alexandria, VA 22312, United States.</p>
    </Legal>
  );
}
