import { describe, expect, it } from "vitest";
import { TENNIS_DATA } from "./data";

const find = (div: "men" | "women", year: number) => TENNIS_DATA.AO[div].filter((f) => f.year === year);

describe("Australian Open results (checked against the published lists, 2026-12-28)", () => {
  it("has 59 finals per draw: 1968-2026, two in 1977, none in 1986", () => {
    for (const div of ["men", "women"] as const) {
      expect(TENNIS_DATA.AO[div]).toHaveLength(59);
      expect(find(div, 1977)).toHaveLength(2);
      expect(find(div, 1986)).toHaveLength(0);
      const years = TENNIS_DATA.AO[div].map((f) => f.year);
      expect(years).toEqual([...years].sort((a, b) => a - b));
    }
  });

  it("keeps the corrected women's finals", () => {
    expect(find("women", 1968)[0]).toMatchObject({ w: "B King", ru: "M Court", n: "USA" });
    expect(find("women", 1969)[0]).toMatchObject({ w: "M Court", ru: "B King" });
    expect(find("women", 1970)[0]).toMatchObject({ w: "M Court", ru: "K Melville" });
    expect(TENNIS_DATA.AO.women.filter((f) => f.w === "E Goolagong")).toHaveLength(4);
  });

  it("keeps the corrected men's finals", () => {
    expect(find("men", 1977).map((f) => f.w)).toEqual(["R Tanner", "V Gerulaitis"]);
    expect(find("men", 1978)[0]).toMatchObject({ w: "G Vilas", ru: "J Marks" });
    expect(find("men", 1979)[0]).toMatchObject({ w: "G Vilas", ru: "J Sadri", s: "7-6 6-3 6-2" });
    expect(find("men", 1980)[0]).toMatchObject({ w: "B Teacher", s: "7-5 7-6 6-3" });
  });
});
