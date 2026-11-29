import type { Metadata } from "next";

export const metadata: Metadata = { title: "Terms of service" };

export default function Terms() {
  return (
    <article className="prose-legal mx-auto max-w-2xl px-4 py-14 sm:px-6">
      <p className="rounded-lg bg-amber-soft px-3 py-2 text-sm text-amber">
        Draft for legal review. These terms are not yet final.
      </p>
      <h1 className="mt-6 text-3xl">Terms of service</h1>
      <p>Last updated 29 November 2026.</p>

      <h2>Using Climbos</h2>
      <p>Climbos is for businesses. You must have the right to connect the accounts and data you add, and to contact the people you message through Climbos.</p>

      <h2>Your approval</h2>
      <p>Climbos prepares emails, posts, ad changes and other actions, but sends or changes nothing outside Climbos until someone in your workspace with permission approves it. You are responsible for what you approve.</p>

      <h2>Messaging and outreach</h2>
      <ul>
        <li>Marketing email, SMS and WhatsApp messages go only to people who agreed to receive them.</li>
        <li>Business outreach must follow the laws where you and the recipient are, and must honour every request to stop.</li>
        <li>We may pause sending if bounce or complaint rates show a problem.</li>
      </ul>

      <h2>Ads and spending</h2>
      <p>Ad spend is charged by the ad platforms to your own account. Climbos stays within the spending limits you set and asks before any change that raises spend.</p>

      <h2>Credits and billing</h2>
      <p>Plans include monthly credits for AI work and paid data. Billing is handled by Polar.</p>

      <h2>Open source</h2>
      <p>The Climbos source code is available under the AGPL-3.0 licence. The Climbos name and logo are not covered by that licence.</p>

      <h2>Contact</h2>
      <p>Questions about these terms: legal@climbos.app.</p>
    </article>
  );
}
