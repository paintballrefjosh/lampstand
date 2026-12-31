import { describe, expect, it } from "vitest";
import { adventSunday, churchSeason, easterSunday, seasonsFrom } from "@lampstand/shared";

const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

describe("church year", () => {
  it("finds Easter and Advent Sunday", () => {
    expect(iso(easterSunday(2025))).toBe("2025-04-20");
    expect(iso(easterSunday(2026))).toBe("2026-04-05");
    expect(iso(easterSunday(2027))).toBe("2027-03-28");
    expect(iso(adventSunday(2022))).toBe("2022-11-27"); // Christmas on a Sunday
    expect(iso(adventSunday(2026))).toBe("2026-11-29");
  });

  it("names the season and color of a date", () => {
    const of = (d: string) => {
      const [y, m, day] = d.split("-").map(Number);
      return churchSeason(y!, m!, day!);
    };
    expect(of("2026-11-28").id).toBe("ordinary");
    expect(of("2026-11-29")).toMatchObject({ id: "advent", color: "blue", week: 1 });
    expect(of("2026-12-30")).toMatchObject({ id: "christmas", color: "white", next: { id: "epiphany", inDays: 8 } });
    expect(of("2027-01-06").id).toBe("christmas");
    expect(of("2027-01-07").id).toBe("epiphany");
    expect(of("2027-02-10")).toMatchObject({ id: "lent", day: 1 }); // Ash Wednesday
    expect(of("2027-03-21").id).toBe("holy-week");
    expect(of("2027-03-28").id).toBe("easter");
    expect(of("2027-05-16")).toMatchObject({ id: "pentecost", color: "red" });
    expect(of("2027-05-17").id).toBe("ordinary");
    expect(of("2027-11-27").next).toMatchObject({ id: "advent", inDays: 1 });
  });

  it("covers every day of a year with no gaps", () => {
    for (let y = 2020; y < 2040; y++) {
      const spans = seasonsFrom(y);
      for (let i = 0; i < spans.length; i++) {
        expect(spans[i]!.days).toBeGreaterThan(0);
        const end = spans[i]!.start + spans[i]!.days * 86_400_000;
        expect(end).toBe(spans[i + 1]?.start ?? adventSunday(y + 1));
      }
    }
  });
});
