// The guides. Every number has a source beside it, or is worked out in the text.
import Link from "next/link";
import type { ReactNode } from "react";
import type { Path } from "./pages";
import type { SceneId } from "./thoughts";

const Out = ({ to, children }: { to: string; children: ReactNode }) => <a href={to} rel="noopener">{children}</a>;
export type Guide = { path: Path; h1: string; lede: string; date: string; scene?: SceneId; body: ReactNode; next: Path[] };
export const GUIDES: Guide[] = [
  {
    path: "/guides/why-people-leave-your-website", h1: "Why people leave your website, and how to find out", date: "2026-12-23", scene: "website",
    lede: "Analytics shows the page people left from. These nine checks help you find the reason. Each takes a few minutes and needs nothing but your own site and a phone.",
    next: ["/test/websites", "/for/online-shops", "/guides/simulated-users-or-real-people"],
    body: <>
      <h2>1. They can’t tell what you do</h2>
      <p>Someone arrives from a search result knowing nothing about you. If the first screen says “Solutions that move you forward”, they have to work it out, and most won’t.</p>
      <p><strong>Check it:</strong> show the first screen to someone outside your company, take it away after five seconds and ask what you sell. Write down their exact words.</p>
      <p><strong>Fix it:</strong> say what it is and who it’s for in the headline. If your tester used a better phrase than yours, use theirs.</p>

      <h2>2. The page doesn’t match what they clicked</h2>
      <p>An ad promised “tea gifts from $14” and the link opens the home page. The visitor now has to find the thing they already found once.</p>
      <p><strong>Check it:</strong> list your five busiest ads, emails and search results. Click each one and look for the promised words on the first screen.</p>
      <p><strong>Fix it:</strong> send each link to the page that repeats its promise. <Link href="/guides/how-to-test-ad-copy">How to test ad copy</Link> has more on this.</p>

      <h2>3. The price arrives late</h2>
      <p>Delivery, tax or a booking fee that first shows on the payment page feels like a trick, even when it’s small. People leave to compare, and forget to come back.</p>
      <p><strong>Check it:</strong> buy your own cheapest product and note the page where you first saw the real total.</p>
      <p><strong>Fix it:</strong> put the delivery cost on the product page. “Delivery $4, free over $40” takes one line.</p>

      <h2>4. It’s slow on a phone</h2>
      <p>Your office connection hides this. Google calls a page good when its largest element appears <Out to="https://web.dev/articles/lcp">within 2.5 seconds</Out> for at least three out of four visits.</p>
      <p><strong>Check it:</strong> open your site on a phone with Wi-Fi off, somewhere with a weak signal. Then run PageSpeed Insights, which is free.</p>
      <p><strong>Fix it:</strong> start with pictures. One photo saved at the size it’s shown often does more than a week of tuning code.</p>

      <h2>5. A button doesn’t do what it says</h2>
      <p>Some buttons do nothing, some forms reload without a message and some links open the wrong thing. Owners rarely notice, because they know which way works.</p>
      <p><strong>Check it:</strong> press every button on your three most visited pages, on a phone, signed out.</p>
      <p><strong>Fix it:</strong> anything that takes a moment should say so at once. Anything that fails should say what to do next.</p>

      <h2>6. They can’t read it</h2>
      <p>Pale grey text looks calm on a designer’s screen and vanishes in sunlight. Accessibility rules ask for a contrast of <Out to="https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html">at least 4.5 to 1</Out> for normal text.</p>
      <p><strong>Check it:</strong> hold the phone at arm’s length outdoors and read a product page aloud. Then set the phone’s text size to large and look again.</p>
      <p><strong>Fix it:</strong> darken the text before you enlarge it. Check buttons, form hints and prices first.</p>

      <h2>7. You ask for too much, too soon</h2>
      <p>Some sites show a pop-up before the first sentence, ask for an account before they show a price, or want a phone number and don’t say why.</p>
      <p><strong>Check it:</strong> open the site in a private window and count what it asks for before it has given anything.</p>
      <p><strong>Fix it:</strong> remove each question you couldn’t defend to the visitor’s face. Explain the ones you keep, right beside the field.</p>

      <h2>8. Something feels off</h2>
      <p>There’s no address or name, the copyright line is three years old, or the reviews all sound like the same person. Visitors seldom complain about this before they leave.</p>
      <p><strong>Check it:</strong> pretend you’ve been cheated online before. Can you find out who runs the site, where they are and how to send something back, in under a minute?</p>
      <p><strong>Fix it:</strong> put a real address, a real way to reach you and the returns rules where people decide, on the product page and at the checkout.</p>

      <h2>9. They were done</h2>
      <p>Not every exit is a problem. Someone who wanted your opening hours, found them and left is a happy visitor.</p>
      <p><strong>Check it:</strong> before you try to “fix” a page with many exits, ask what people came to it for, and whether it gave them that.</p>

      <h2>Where to start</h2>
      <p>Take the page with the most visitors and the worst result, and give one person one task on it while you watch and say nothing. Do it with five people if you can. You’ll see the same two or three problems again and again, and those come first.</p>
      <p>If you can’t find five people this week, <Link href="/test/websites">simulated visitors</Link> can do the first round. They’re good at finding confusing, broken and off-putting things. They can’t tell you how much more you’ll sell, so measure that with your real visitors afterwards.</p>
    </>,
  },
  {
    path: "/guides/how-to-test-an-email", h1: "How to test an email before you send it", date: "2026-12-23", scene: "email",
    lede: "You can’t take an email back. This checklist goes in the order your reader does: the inbox, the first screen, the link, and the parts only a mail server sees.",
    next: ["/test/emails", "/for/marketing-teams", "/guides/how-to-test-ad-copy"],
    body: <>
      <h2>Read it as a line in a list</h2>
      <p>Nobody meets your email on its own. They see a sender, a subject and a few words of preview text, between a bill and a message from their sister.</p>
      <ul>
        <li><strong>Sender:</strong> would they know the name? “Margit at Larkmoor Tea” beats “info”.</li>
        <li><strong>Subject:</strong> cover the sender and read it alone. If it could come from any company, make it more specific.</li>
        <li><strong>Preview text:</strong> if you don’t set it, mail apps show whatever comes first, which is often “View in browser”. Use it to add something the subject left out.</li>
      </ul>
      <p>Send it to yourself, wait until ten other emails have arrived, then look at the list on your phone. Would you open it if it weren’t yours?</p>

      <h2>Check the first screen on a phone</h2>
      <p>Open it and don’t scroll. You should be able to tell who it’s from, what it’s about and what you’re meant to do. If a large picture fills the screen, the reader has to work before they get anything.</p>
      <p>Then turn pictures off in your mail app’s settings and open it again. Some people read it that way every day. If the message or the button was part of a picture, they get nothing.</p>

      <h2>Give it one job</h2>
      <p>Count your links. If there are nine, which one matters? Make that one a button with words that say what happens: “See the spring tea” tells people more than “Learn more”. The rest can be plain links below.</p>
      <p>Click every link in the test copy, not in the editor. Check that the page behind the main one repeats what the email promised.</p>

      <h2>Say the awkward part</h2>
      <p>Tell readers what delivery costs, when the offer ends, or that they’ll pay after 30 days. They find out anyway, usually one click later, and then they trust you less.</p>

      <h2>Pass the checks people never see</h2>
      <p>Gmail publishes <Out to="https://support.google.com/a/answer/81126">rules for senders</Out>, and other large mail services ask for much the same.</p>
      <ul>
        <li>Your domain needs SPF or DKIM. If you send more than 5,000 messages a day to Gmail accounts, it needs both, and DMARC too.</li>
        <li>Marketing emails at that volume need one-click unsubscribe, which uses <Out to="https://www.rfc-editor.org/rfc/rfc8058">two headers in the message</Out>, and a visible unsubscribe link in the text.</li>
        <li>Don’t hide the unsubscribe link. Someone who can’t find it will press the spam button, and that hurts every email you send later.</li>
      </ul>
      <p>To check a message, send it to a Gmail address, open the three-dot menu and choose “Show original”. SPF, DKIM and DMARC should each say PASS.</p>

      <h2>For cold emails, two more</h2>
      <ul>
        <li><strong>Why them?</strong> The first sentence should be true of this reader and few others. If you could swap in another company’s name, it isn’t personal yet.</li>
        <li><strong>What does a yes cost?</strong> “Can we have 30 minutes on Thursday?” is a lot to ask a stranger. A question they can answer in one line is easier to reply to.</li>
      </ul>
      <p>Check the law as well. In the EU and the UK you often need consent or a clear lawful reason before you email someone, and in the US every commercial email needs a postal address and a way to opt out.</p>

      <h2>Then let somebody else read it</h2>
      <p>You know what you meant, so you can’t test whether it’s clear. Show it to someone who doesn’t, and ask three questions: What do they want from me? What will happen if I click? What nearly made you stop reading?</p>
      <p>climbOS does this with <Link href="/test/emails">simulated readers</Link>, who find your email in a full inbox and say why they opened it or didn’t. It’s a way to catch confusion before you send. It won’t predict your open rate.</p>
    </>,
  },
  {
    path: "/guides/how-to-test-ad-copy", h1: "How to test ad copy before you spend on it", date: "2026-12-23", scene: "search-ad",
    lede: "A live split test is the final judge of an ad. It’s also slow and costs money, so it pays to walk in with two good versions and no obvious mistakes.",
    next: ["/test/ads-and-social", "/for/marketing-teams", "/guides/why-people-leave-your-website"],
    body: <>
      <h2>Write versions that disagree</h2>
      <p>“Fresh loose leaf tea” against “Loose leaf tea, fresh” teaches you nothing. Test two different reasons to buy:</p>
      <ul>
        <li><strong>What it is:</strong> “Loose leaf tea from four family farms”</li>
        <li><strong>What it solves:</strong> “A present they won’t already have”</li>
        <li><strong>What it costs:</strong> “Tea gifts from $14, wrapped for free”</li>
      </ul>
      <p>If one wins, you’ve learned something about your customers that you can use on the page and in the emails as well.</p>

      <h2>Read it among its neighbors</h2>
      <p>Search for your main keyword and copy down the other ads. Put yours in the list. If three of them say “free delivery”, it won’t help you stand out, though leaving it out might hurt.</p>
      <p>For a social ad, take a screenshot of your own feed and paste your picture into it. Scroll past it at normal speed. Did you see it? Could you read the words in it?</p>

      <h2>Check that every combination makes sense</h2>
      <p>A responsive search ad on Google takes <Out to="https://support.google.com/google-ads/answer/7684791">up to 15 headlines of 30 characters and 4 descriptions of 90</Out>, and Google picks which ones to show together. Read random pairs aloud. “Free Delivery” beside “Free Delivery Over $40” looks careless, and a headline that only works after another one will sometimes appear alone.</p>

      <h2>Click it</h2>
      <p>Open the landing page on a phone, straight from the ad. Look for the ad’s exact promise on the first screen: the same product, price and words. When the page starts a new conversation, you’ve paid for a click and lost the person.</p>

      <h2>Work out whether a live test can answer you</h2>
      <p>Small differences need a lot of people. Say 3% of visitors buy, and you want to be able to spot a rise to 3.6%. A common rule of thumb asks for 16 × p × (1 − p) ÷ d² people per version, where p is the average rate and d is the difference:</p>
      <p>16 × 0.033 × 0.967 ÷ 0.006² ≈ 14,000 visitors for each version.</p>
      <p>If you get 500 visitors a week, that’s more than a year for two versions. Test something bolder, measure an earlier step such as clicks, or decide by judgment and move on.</p>

      <h2>Run the live test properly</h2>
      <ul>
        <li>Change one idea at a time, or you won’t know what won.</li>
        <li>Decide the number of visitors before you start, and don’t stop the day one version pulls ahead. Early leads often vanish.</li>
        <li>Run whole weeks. People behave differently on Sundays.</li>
        <li>Judge by sales or sign-ups if you have enough of them. The ad with the most clicks can bring the wrong people.</li>
      </ul>

      <h2>Use simulated people to get to two</h2>
      <p>Before a live test, <Link href="/test/ads-and-social">simulated viewers</Link> can meet your ad in a feed or on a results page and say what they thought it was, what put them off and what they tapped instead. That’s useful for dropping the unclear versions. It’s no replacement for the live test, and climbOS says “too close to call” when the versions are.</p>
    </>,
  },
  {
    path: "/guides/simulated-users-or-real-people", h1: "Simulated users or real people?", date: "2026-12-23",
    lede: "We make a tool that uses simulated people, so you’d expect us to say they’re always enough. They aren’t. Here’s when we’d use them, and when we wouldn’t.",
    next: ["/people", "/how-it-works", "/test"],
    body: <>
      <h2>What a simulated user is</h2>
      <p>An AI model is given a person to play: their age, job, reason for coming, how patient they are, how well they see. In a tool like climbOS that person then uses a real website in a real browser, step by step, and says what they think. Other tools only ask the model what such a person would say, without letting them use anything. Those are closer to a survey with invented answers.</p>
      <p>Researchers are building such agents too. <Out to="https://arxiv.org/abs/2502.12561">UXAgent</Out>, for example, sends simulated users through websites so a researcher can try out a study before running it with people.</p>

      <h2>Which one for which question</h2>
      <div className="mt-6 overflow-x-auto" tabIndex={0} role="region" aria-label="Which kind of test to use">
        <table className="w-full min-w-[36rem] text-left text-[16px] leading-6">
          <thead><tr className="border-b border-line-3"><th scope="col" className="py-3 pr-6 font-semibold">Your question</th><th scope="col" className="py-3 pr-6 font-semibold">Start with</th><th scope="col" className="py-3 font-semibold">Because</th></tr></thead>
          <tbody>{([
            ["Is anything broken or confusing?", "Simulated", "Fast, repeatable, and these problems are visible on the screen"],
            ["Does it work with large text or a screen reader?", "Both", "Simulated visitors find the plain faults. People who use these tools every day find the rest"],
            ["Which of five drafts is unclear?", "Simulated", "Cheap enough to do before anyone else sees them"],
            ["What do our customers need?", "Real people", "A model only knows what it was told about them"],
            ["Will they pay $40 for it?", "Real people", "The only proof is a real purchase"],
            ["Did the fix work?", "Both", "Simulated visitors check that the obstacle is gone, your analytics checks that it mattered"],
          ] as const).map(([q, a, b]) => <tr key={q} className="border-b border-line-2 align-top"><th scope="row" className="py-3.5 pr-6 font-medium">{q}</th><td className="whitespace-nowrap py-3.5 pr-6">{a}</td><td className="py-3.5 text-fg-2">{b}</td></tr>)}</tbody>
        </table>
      </div>

      <h2>Where simulated users go wrong</h2>
      <ul>
        <li><strong>They’re too polite and too thorough.</strong> Nielsen Norman Group says that synthetic users often give <Out to="https://www.nngroup.com/articles/synthetic-users/">shallow or overly favorable feedback</Out>. climbOS gives its visitors limited patience and lets them leave, which helps, but doesn’t cure it.</li>
        <li><strong>They’re more alike than people are.</strong> One model plays them all. Ten simulated visitors who agree are weaker evidence than ten people who do.</li>
        <li><strong>They have no past with you.</strong> They never had a parcel go missing or a bad call with your support team.</li>
        <li><strong>They can be sure and wrong.</strong> Look for the screenshot. If you can’t see the problem yourself, treat it as a question.</li>
      </ul>

      <h2>How to use both</h2>
      <ol>
        <li>Send simulated visitors first and fix what’s plainly broken.</li>
        <li>Watch five real people try the improved version. They’ll now show you the deeper problems, instead of all tripping over the same dead button.</li>
        <li>Release it and measure what changes.</li>
        <li>When you change the page again, send the simulated visitors back to check that nothing old has returned.</li>
      </ol>
      <h2>Tell people which it was</h2>
      <p>“Eight in ten users liked it” means something quite different if the users were simulated. Say so in the report, every time. Never use a simulated person’s words as a customer review.</p>
      <p>To see what a simulated visit looks like, <Link href="/sample">read the example report</Link> or <Link href="/people">meet the people</Link>.</p>
    </>,
  },
];
