import { test, expect, describe } from "vitest";
import { CronosExpression } from "../src/index.js";

const nextN = (
  expr: string,
  timezone: string,
  from: string,
  n: number,
  options: { missingHour?: "insert" | "offset" | "skip" } = {}
) =>
  CronosExpression.parse(expr, { timezone, ...options })
    .nextNDates(new Date(from), n)
    .map((d) => d.toISOString());

describe("missingHour 'insert' with gaps that are not one hour on the hour (#40)", () => {
  // America/Caracas, 1 May 2016: 02:30 -04:30 -> 03:00 -04:00 (07:00Z), a 30 minute gap.
  test("Caracas: 02:45 is inserted at the offset change", () => {
    expect(nextN("45 2 * * *", "America/Caracas", "2016-04-30T07:00:00Z", 3)).toEqual([
      "2016-04-30T07:15:00.000Z",
      "2016-05-01T07:00:00.000Z",
      "2016-05-02T06:45:00.000Z",
    ]);
  });

  test("Caracas: several missing times insert a single time at the offset change", () => {
    expect(nextN("*/10 2 * * *", "America/Caracas", "2016-05-01T06:00:00Z", 6)).toEqual([
      "2016-05-01T06:30:00.000Z",
      "2016-05-01T06:40:00.000Z",
      "2016-05-01T06:50:00.000Z",
      "2016-05-01T07:00:00.000Z",
      "2016-05-02T06:00:00.000Z",
      "2016-05-02T06:10:00.000Z",
    ]);
  });

  test("Caracas: the inserted time is not repeated once it has passed", () => {
    expect(nextN("45 2 * * *", "America/Caracas", "2016-05-01T07:00:00Z", 1)).toEqual([
      "2016-05-02T06:45:00.000Z",
    ]);
  });

  // Australia/Lord_Howe, 6 Oct 2019: 02:00 +10:30 -> 02:30 +11:00 (15:30Z), a 30 minute gap.
  test("Lord Howe: 02:15 is inserted at the offset change", () => {
    expect(nextN("15 2 * * *", "Australia/Lord_Howe", "2019-10-05T15:00:00Z", 3)).toEqual([
      "2019-10-05T15:30:00.000Z",
      "2019-10-06T15:15:00.000Z",
      "2019-10-07T15:15:00.000Z",
    ]);
  });

  // America/Nuuk, 26 Mar 2016: 22:00 -03:00 -> 23:00 -02:00 (01:00Z).
  test("Nuuk: a time in the missing 22:00 hour is inserted at the offset change", () => {
    const dates = nextN("30 * * * *", "America/Nuuk", "2016-03-26T23:30:00Z", 6);
    expect(dates).toContain("2016-03-27T01:00:00.000Z");
    expect(dates).not.toContain("2016-03-27T01:30:00.000Z");
  });

  test("Caracas: missingHour 'skip' skips the missing time instead of shifting it", () => {
    expect(
      nextN("45 2 * * *", "America/Caracas", "2016-04-30T07:00:00Z", 2, {
        missingHour: "skip",
      })
    ).toEqual(["2016-04-30T07:15:00.000Z", "2016-05-02T06:45:00.000Z"]);
  });
});
