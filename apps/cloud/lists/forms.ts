// Forms from Livoform and meetings from Meetrao. What the web server may call.
import { internal as i } from "../convex/_generated/api";

export const forms = {
  "forms.list": ["action", i.forms.list], "forms.chosen": ["query", i.forms.chosen], "forms.get": ["action", i.forms.get], "forms.choose": ["action", i.forms.choose], "forms.save": ["action", i.forms.save],
  "forms.answers": ["query", i.forms.answers], "forms.answerOf": ["query", i.forms.answerOf], "forms.attach": ["action", i.forms.attach], "forms.again": ["mutation", i.forms.again],
  "meetings.types": ["action", i.meetings.types], "meetings.list": ["query", i.meetings.list], "meetings.get": ["query", i.meetings.get], "meetings.mark": ["mutation", i.meetings.mark],
} as const;
