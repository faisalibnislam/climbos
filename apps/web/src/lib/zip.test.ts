import { describe, expect, it } from "vitest";
import { crc32, toCsv, zip } from "./zip";

describe("zip", () => {
  it("computes the standard CRC-32", () => {
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
  });

  it("writes a stored archive with local headers, a directory and an end record", () => {
    const z = zip([{ name: "a.csv", data: "x\r\n" }, { name: "b.csv", data: "yy" }], new Date(2026, 10, 29, 12, 0, 0));
    const v = new DataView(z.buffer);
    expect(v.getUint32(0, true)).toBe(0x04034b50);
    const end = z.length - 22;
    expect(v.getUint32(end, true)).toBe(0x06054b50);
    expect(v.getUint16(end + 10, true)).toBe(2);
    const dirAt = v.getUint32(end + 16, true);
    expect(v.getUint32(dirAt, true)).toBe(0x02014b50);
    expect(new TextDecoder().decode(z.slice(30, 35))).toBe("a.csv");
  });

  it("quotes CSV cells and defuses formulas", () => {
    expect(toCsv([{ a: "x,y", b: '=SUM(1)', c: null, d: { k: 1 } }])).toBe('a,b,c,d\r\n"x,y",\'=SUM(1),,"{""k"":1}"\r\n');
    expect(toCsv([])).toBe("");
  });
});
