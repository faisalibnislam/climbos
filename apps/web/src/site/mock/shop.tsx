/* eslint-disable @next/next/no-img-element */
// Larkmoor Tea, the made-up shop, coded. Its faults are the ones the example report finds: a button that does nothing, delivery that
// shows up in the basket, a price that changes and terms in pale print. `t` names the spots a visitor's pointer goes to.
import type { ReactNode } from "react";
import { cx } from "../look";
import { Larkmoor } from "./logos";

export type ShopPage = "home" | "teas" | "subscribe" | "about" | "basket";
export type Spot = "find" | "all" | "teas" | "subscribe" | "about" | "farms" | "lark" | "hollow" | "ember" | "words" | "terms" | "delivery" | "tin" | "email" | "place";
type Props = { page: ShopPage; /** The spot with a ring around it, as in a report. */ hot?: Spot; /** Outlines words with what somebody said about them. */ mark?: (spot: Spot, words: string) => ReactNode; onFind?: () => void; onOrder?: () => void; typed?: string };

export function Shop({ page, hot, mark, onFind, onOrder, typed }: Props) {
  const at = (t: Spot, className?: string) => ({ "data-t": t, className: cx(className, hot === t && "hot") || undefined }), say = (t: Spot, words: string) => mark?.(t, words) ?? words;
  const tea = (t: Spot, name: string, note: ReactNode, price: string, tin: string) => <div className="tea"><img src={`/site/pictures/tin-${tin}.webp`} alt="" width={404} height={640} /><b>{name}</b><span>{note}</span><div className="price">{price}</div><span {...at(t, "btn")}>Add {name}</span></div>;
  return (
    <div className="shop">
      <header><Larkmoor style={{ height: "calc(34 * var(--u))", width: "auto", marginRight: "auto" }} /><span {...at("teas")}>Teas</span><span {...at("subscribe")}>{say("subscribe", "Subscribe")}</span><span {...at("about")}>About</span><span>Basket</span></header>
      <div className="main">
        {page === "home" && <>
          <div className="hero">
            <div><h3>Loose tea, posted to you in tins</h3><p>Twelve teas from <span {...at("farms")}>{say("farms", "four family farms")}</span>. Order one tin, or have a new one arrive each month.</p>
              {onFind ? <button type="button" tabIndex={-1} onClick={onFind} {...at("find", "btn")}>Find my tea</button> : <span {...at("find", "btn")}>{say("find", "Find my tea")}</span>}<span {...at("all", "btn ghost")}>See all teas</span></div>
            <img className="art" src="/site/pictures/shop.webp" alt="" width={1200} height={800} />
          </div>
          <h4>Where it comes from</h4><p>We buy straight from four farms in Assam, Darjeeling, Uji and Nuwara Eliya, and pack every tin in Larkmoor the week it ships.</p>
        </>}
        {page === "teas" && <><h3>All teas</h3><div className="teas">
          {tea("lark", "Morning Lark", "Strong black tea, good with milk", "$14", "amber")}
          {tea("hollow", "Green Hollow", <span {...at("words")}>Second flush kabusecha, umami-forward</span>, "$19", "green")}
          {tea("ember", "Late Ember", "Caffeine-free, with orange and clove", "$13", "rose")}
        </div></>}
        {page === "subscribe" && <><h3>A new tin every month</h3><p>We choose a tea, you tell us what you liked. $16 a month.</p><span className="btn">Start a subscription</span><p {...at("terms", "faint")}>Renews for 12 months. Cancel by post up to 30 days before your renewal date.</p></>}
        {page === "about" && <><h3>Four farms, one packing table</h3><p>Larkmoor Tea is run by two sisters. We visit each farm every year and print the picking date on every tin.</p></>}
        {page === "basket" && <>
          <h3>Your basket</h3><div {...at("tin", "row")}><span>1 tin</span><span>$14.00</span></div><div {...at("delivery", "row")}><span>Delivery and handling</span><span>$9.50</span></div><div className="row"><b>Total</b><b>$23.50</b></div>
          <div {...at("email", "field")}>Email<span>{typed}</span></div><div className="field">Address<span /></div><div style={{ marginTop: "calc(18 * var(--u))" }}>{onOrder ? <button type="button" onClick={onOrder} {...at("place", "btn")}>Place order</button> : <span {...at("place", "btn")}>Place order</span>}</div>
        </>}
      </div>
    </div>
  );
}
/** The shop on a device: a phone's frame, or a window with its address. */
export function Device({ phone, children, className, address = "larkmoor.example", label }: { phone?: boolean; children: ReactNode; className?: string; address?: string; label?: string }) {
  const a11y = label ? { role: "img", "aria-label": label } : { "aria-hidden": true };
  return phone
    ? <div {...a11y} className={cx("handset relative", className)}><div className="mock phone relative h-full bg-[#fffaf0]">{children}</div></div>
    : <div {...a11y} className={cx("window relative", className)}><div className="bar"><i /><i /><i /><span>{address}</span></div><div className="mock wide relative overflow-hidden bg-[#fffaf0]">{children}</div></div>;
}
