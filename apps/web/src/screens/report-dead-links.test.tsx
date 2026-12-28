// A link that leads nowhere is under Problems even when no visitor pressed it: the first test with Haiku walked past a dead App Store button.
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
vi.mock("@/lib/app", () => ({ useApp: () => ({ team: "t" }) }));
import { DeadLinks } from "./report-problems";

const store = { url: "https://apps.example/search?term=Pots", status: 404, text: "App Store", count: 6 };
test("says what the button says, where it leads, the error and how many there are", () => {
  const one = renderToStaticMarkup(<DeadLinks links={[store]} />);
  for (const said of ["1 link leads nowhere", "“App Store”", store.url, "Error 404, in 6 places", "This one answers"]) expect(one).toContain(said);
  const two = renderToStaticMarkup(<DeadLinks links={[store, { ...store, url: "https://a.example/gone", text: "", count: 1 }]} />);
  for (const said of ["2 links lead nowhere", "A link without words", "Error 404</span>"]) expect(two).toContain(said);
});
