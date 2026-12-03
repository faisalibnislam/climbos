// December audit #36: addresses that arrive in capitals read in proper case in Find, with codes kept.
import { describe, expect, it } from "vitest";
import { displayAddress } from "./address-case";

describe("displayAddress", () => {
  it.each([
    ["455 STREET LANE, LEEDS", "455 Street Lane, Leeds"],
    ["455 STREET LANE, LEEDS LS1 4AP", "455 Street Lane, Leeds LS1 4AP"],
    ["FLAT 2B, 10 HIGH ST, STOKE-ON-TRENT ST4 2AA", "Flat 2B, 10 High St, Stoke-on-Trent ST4 2AA"],
    ["1600 PENNSYLVANIA AVE NW, WASHINGTON, DC 20500", "1600 Pennsylvania Ave NW, Washington, DC 20500"],
    ["350 5TH AVE, NEW YORK, NY 10118", "350 5th Ave, New York, NY 10118"],
    ["PO BOX 123, SEATTLE WA 98101", "PO Box 123, Seattle WA 98101"],
    ["P.O. BOX 9, TORONTO, ON M5V 2T6", "P.O. Box 9, Toronto, ON M5V 2T6"],
    ["12 O'CONNELL STREET, DUBLIN", "12 O'Connell Street, Dublin"],
    ["3 MCDONALD ROAD, ISLE OF DOGS, LONDON E14 3AA, UK", "3 McDonald Road, Isle of Dogs, London E14 3AA, UK"],
    ["44 IN THE PARK ROAD, STRATFORD UPON AVON", "44 In the Park Road, Stratford upon Avon"],
    ["1 KING'S ROAD, SYDNEY NSW 2000", "1 King's Road, Sydney NSW 2000"],
    ["21 RUE DE LA PAIX, 75002 PARIS", "21 Rue de la Paix, 75002 Paris"],
  ])("%s", (raw, shown) => {
    expect(displayAddress(raw)).toBe(shown);
  });

  it("leaves addresses that already have lower case, empty values and numbers alone", () => {
    expect(displayAddress("10 Downing Street, London SW1A 2AA")).toBe("10 Downing Street, London SW1A 2AA");
    expect(displayAddress("12 rue de Rivoli, PARIS")).toBe("12 rue de Rivoli, PARIS");
    expect(displayAddress(null)).toBe("");
    expect(displayAddress("")).toBe("");
    expect(displayAddress("75002")).toBe("75002");
  });

  it("only changes the display: the input string is untouched", () => {
    const stored = "455 STREET LANE, LEEDS";
    displayAddress(stored);
    expect(stored).toBe("455 STREET LANE, LEEDS");
  });
});
