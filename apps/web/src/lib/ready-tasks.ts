// Tasks people test most, to pick with one press on New test. Each says in plain words what visitors want, what shows that somebody did it, and what they never do.
// What shows success is set only where climbOS can see it on any website. A guess, such as /pricing on a site that calls it /plans, would count everyone as failing.
import type { IconName } from "@/ui/icons";
import type { Draft } from "@/screens/app";

type Goal = Pick<Draft, "goalPage" | "goalText">;
type Told = Goal & Pick<Draft, "signedIn">;
export type ReadyTask = { id: string; title: string; icon: IconName; task: string; /** A page that comes after the last button. The study stops that button, so pressing it is what counts. */ after?: string; /** Only somebody who is signed in gets that far. */ signedIn?: true; /** What shows success, as the form stands. */ shows: (d: Told) => string; never: string };

const named = (d: Goal) => Boolean(d.goalPage.trim() || d.goalText.trim());
const YOURS = "climbOS sees for itself who gets to the page or words you named.";
/** What is said of a task that ends in a button: that it counts, that it needs a sign-in, or that visitors are taken at their word. */
const ends = (after: string, pressed: string, signIn?: string) => (d: Told) => (named(d) ? (d.goalPage === after && !d.goalText.trim() ? pressed : YOURS) : signIn && !d.signedIn ? signIn : "No page is named, so it goes by what visitors say.");
const SENT = "/thank-you*", CONFIRMED = "/cancellation-confirmed*";

export const READY_TASKS: ReadyTask[] = [
  { id: "price", title: "Find the price", icon: "circle-dollar", task: "Find out what it costs you in the end, with everything that comes on top.",
    shows: (d) => (named(d) ? YOURS : "Name the page with your prices below, such as /pricing, and climbOS sees who gets there."), never: "They never buy anything." },
  { id: "cancel", title: "Cancel or downgrade", icon: "circle-xmark", task: "You pay for this every month and don’t use all of it any more. Cancel it, or move to a cheaper plan.", after: CONFIRMED, signedIn: true,
    shows: ends(CONFIRMED, "It counts once they press the last button.", "Visitors aren’t signed in, so they can only find out how. With “Visit while signed in” they get to the last button."), never: "Nothing is canceled or changed: climbOS stops the last button." },
  { id: "mistake", title: "Recover from a mistake", icon: "rotate-left", task: "Do something here that you’d want to take back, such as picking the wrong thing or typing it wrong. Then put it right without starting over.",
    shows: (d) => (named(d) ? YOURS : "No page shows this, so it goes by what visitors do and say."), never: "They never send, buy or delete anything." },
  { id: "support", title: "Contact support", icon: "headset", task: "Something you got here doesn’t work. Find someone who can help, and send them your question.", after: SENT,
    shows: ends(SENT, "It counts once they press the last button of your form. No form? Clear the page below."), never: "Nobody gets a message: climbOS stops the Send button." },
];
/** What picking one changes in the form. */
export const readyTask = (d: Pick<Draft, "signedIn">, t: ReadyTask): Pick<Draft, "task" | "goalPage" | "goalText"> => ({ task: t.task, goalPage: t.after && (d.signedIn || !t.signedIn) ? t.after : "", goalText: "" });
/** The ready one the form holds, word for word. */
export const pickedTask = (d: Pick<Draft, "task">): ReadyTask | undefined => READY_TASKS.find((t) => t.task === d.task.trim());
