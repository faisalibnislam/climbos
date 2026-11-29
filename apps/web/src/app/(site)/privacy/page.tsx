import type { Metadata } from "next";

export const metadata: Metadata = { title: "Privacy policy" };

export default function Privacy() {
  return (
    <article className="prose-legal mx-auto max-w-2xl px-4 py-14 sm:px-6">
      <p className="rounded-lg bg-amber-soft px-3 py-2 text-sm text-amber">
        Draft for legal review. This policy is not yet final.
      </p>
      <h1 className="mt-6 text-3xl">Privacy policy</h1>
      <p>Last updated 29 November 2026.</p>

      <h2>Who we are</h2>
      <p>Climbos is a growth and marketing service for businesses, run at climbos.app. Its source code is public under the AGPL-3.0 licence.</p>

      <h2>What we collect</h2>
      <ul>
        <li>Your account: your name, email address and profile picture from your Google account when you sign in.</li>
        <li>Your workspace: the business details you enter, such as your website, what you sell and your goals.</li>
        <li>Data from services you connect, such as Google Search Console, Google Analytics, your store or your ad accounts. We only read what you allow, and you can disconnect at any time.</li>
        <li>Records of what you approve and change, kept in an audit log for your workspace.</li>
      </ul>

      <h2>How we use it</h2>
      <ul>
        <li>To run the service: audits, plans, reports and the actions you approve.</li>
        <li>To bill you and keep your credit balance.</li>
        <li>To keep the service secure and fix problems.</li>
      </ul>
      <p>We do not sell your data. We do not use data from your connected Google accounts for advertising, and we use it only to provide the features you see in Climbos.</p>

      <h2>Who processes it for us</h2>
      <ul>
        <li>Supabase (database and sign-in), Vercel (website hosting) and Fly.io (background work).</li>
        <li>Resend (email) and, when you use them, Twilio (SMS) and Meta (WhatsApp).</li>
        <li>AI providers that run the analysis, such as Anthropic, OpenAI or Google, unless you supply your own key.</li>
        <li>Polar (billing and tax).</li>
      </ul>

      <h2>Your choices</h2>
      <ul>
        <li>You can export or delete your workspace, and ask us for a copy of your personal data or to delete it.</li>
        <li>You can disconnect any connected service at any time; we then stop reading from it.</li>
      </ul>

      <h2>Contact</h2>
      <p>Questions about privacy: privacy@climbos.app.</p>
    </article>
  );
}
