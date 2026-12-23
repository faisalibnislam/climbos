# Function first: the next step for Hillside

The owner asked on 2026-12-23 whether the dashboard is "too confusing and visual design over functions". Looking at the live app with real data, partly yes. This is the plan. All of it is built (branch `hillside`, not live yet).

## What is wrong, measured on the live app (window 1343 by 889)

- Home: the hill takes 65% of the page to show two websites that are also in the sidebar and in the list below. The 31 open problems, which are the work, are only a number.
- One website: 65% of the page shows two grades, 74 and 73.
- Report: the hill fills the whole first screen. The first fix is three screens down, or one press on "See what to fix first".
- People: 31% of the page is decoration.
- The same picture means four things. Height is the grade on Home, the number of steps taken in a report, a step of a form in New test, and nothing on People. In a report it misleads: someone who took eight steps and left because they didn't trust the site stands above someone who left early.

## Rules

1. The first screen answers "what do I do now?" with things to press, before any picture.
2. The hill appears where it explains something, and height means one thing: how close people got. Grades are numbers and a small line.
3. The picture takes at most a quarter of the first screen, except while a test runs and before the first test.
4. Nothing is said three times on one page.

## Pages

1. **Home** becomes "What needs you". A short hill strip with the headline, then up to five things in order: a test that is stuck or running, a grade that dropped, the worst open problems. Each has its website, why it matters, and one button that does it (Copy the fix, See why, Test again). Then the websites as one table: grade, change, problems, last test. As built, Home and Websites are two rows in the sidebar: Home shows up to eight websites, and `/app/projects` is the plain list with search, filters, archive and Dashboard. A grade counts as dropped from three points down, because two tests of the same website can differ by less.
2. **One website**: name, grade, change and a small line of past grades in one row. Then the problems to fix, then the tests.
3. **Report**: grade, headline and the top three fixes with Copy the fix come first. The hill follows as "Where people stopped". Its steps are how it ended (left early, tried and gave up, got what they came for), not how many clicks were made. The person's card stays beside it.
4. **People** and **New test**: no hill on People, only the group and its people. New test keeps its three steps as a slim row.
5. **While a test runs** and **before the first test**: the full hill stays. There it shows something no list can.

## Choices made while building

- "Left early" means within two steps, and only when others stayed for at least five. An email or an ad is read in a step or two, so nobody leaves those early.
- "Further than last time" compares how the two visits ended, not the number of clicks.
- The report's own five-line summary leaves out its rows about problems in the app, because the fixes stand above it. Shared links, PDFs and exports keep them.
- While a test runs, height still means steps taken: nobody has ended yet.
- The five-second check with real people is still to do.

## How we know it worked

- Home, one website and People: picture at most 25% of the first screen.
- The worst problem and its fix can be read and copied from Home without opening another page.
- A report shows its top three fixes on the first screen at 1280 by 720.
- Someone who has never seen the app can say what to do next within five seconds. Ask two or three real people, and run climbOS on itself.

## Order

Home first, shown on localhost before anything else is built. Then one website and the report together, then People and New test. Sidebar, addresses, features, shared links and PDFs stay as they are.
