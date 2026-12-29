import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
vi.mock("server-only", () => ({}));
const { Button, PageHeader } = await import("./kit");

test("on a narrow page the main action comes first in the row that slides, so the edge never cuts it", () => {
  const html = renderToStaticMarkup(<PageHeader title="shop.example"><Button>Share</Button><Button kind="primary">Review again</Button></PageHeader>);
  expect(html).toContain("@max-[768px]/page:[&amp;&gt;[data-main]]:order-first"); expect(html.match(/data-main/g)).toHaveLength(2); expect(html).toMatch(/<button[^>]*data-main="true"[^>]*>Review again/);
});
