// The hillside at the top of the home page. Its steps are here so that the picture (apps/runner/sample/terraces.ts) and the visitors standing on it agree.
export type Spot = [number, number];
export const CLIMB = {
  wide: { w: 2000, h: 900, steps: [[-60, 790], [250, 690], [700, 560], [1160, 420], [1620, 280], [2060, 280]] as Spot[] },
  tall: { w: 800, h: 1040, steps: [[-40, 940], [70, 830], [270, 670], [470, 510], [660, 350], [840, 350]] as Spot[] },
};
/** How far each visitor of the example report got: the step they stopped on (1 is the home page, 4 the order) and where on it they stand, from 0 to 1. */
export const STOPS: { who: string; step: number; at: number; say: string; end: string }[] = [
  { who: "Carlos Mendoza", step: 1, at: 0.5, say: "Button is broken. I have customers waiting", end: "Left from the home page" },
  { who: "Robert Hayes", step: 2, at: 0.3, say: "I can hardly read that, but it says twelve months and cancel by post", end: "Left before subscribing" },
  { who: "Kwame Asante", step: 2, at: 0.72, say: "Cancel by post? Twelve months? That’s how they catch you", end: "Left before subscribing" },
  { who: "Maya Thompson", step: 3, at: 0.3, say: "Delivery is $9.50? On a $14 tin? No", end: "Left from the basket" },
  { who: "Priya Nair", step: 3, at: 0.72, say: "The basket says $14, the page said $19. I don’t trust this total", end: "Left from the basket" },
  { who: "Ingrid Solberg", step: 4, at: 0.42, say: "That’s the order in", end: "Pressed the last button, and climbOS stopped it there" },
];
export const SIGNS = ["Home page", "Picking a tea", "Basket", "Order"];
