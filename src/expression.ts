import {
  _parse,
  DaysFieldValues,
  YearsField,
  WarningType,
  type Warning,
} from "./parser.js";
import { CronosDate, CronosTimezone } from "./date.js";
import { type DateSequence } from "./scheduler.js";
import { flatMap } from "./utils.js";

const hourinms = 60 * 60 * 1000;
const findFirstFrom = (from: number, list: number[]) =>
  list.findIndex((n) => n >= from);

export class CronosExpression implements DateSequence {
  private timezone: CronosTimezone | undefined;
  private skipRepeatedHour = true;
  private missingHour: "insert" | "offset" | "skip" = "insert";
  private _warnings: Warning[] | null = null;

  private constructor(
    public readonly cronString: string,
    private readonly seconds: number[],
    private readonly minutes: number[],
    private readonly hours: number[],
    private readonly days: DaysFieldValues,
    private readonly months: number[],
    private readonly years: YearsField
  ) {}

  static parse(
    cronstring: string,
    options: {
      timezone?: string | number | CronosTimezone;
      skipRepeatedHour?: boolean;
      missingHour?: CronosExpression["missingHour"];
      strict?: boolean | { [key in WarningType]?: boolean } | undefined;
    } = {}
  ) {
    const parsedFields = _parse(cronstring);

    if (options.strict) {
      let warnings = flatMap(parsedFields, (field) => field.warnings);
      if (typeof options.strict === "object") {
        warnings = warnings.filter(
          (warning) =>
            !!(options.strict as { [key in WarningType]?: boolean })[
              warning.type
            ]
        );
      }
      if (warnings.length > 0) {
        throw new Error(
          `Strict mode: Parsing failed with ${warnings.length} warnings`
        );
      }
    }

    const expr = new CronosExpression(
      cronstring,
      parsedFields[0].values,
      parsedFields[1].values,
      parsedFields[2].values,
      parsedFields[3].values,
      parsedFields[4].values,
      parsedFields[5]
    );

    expr.timezone =
      options.timezone instanceof CronosTimezone
        ? options.timezone
        : options.timezone !== undefined
        ? new CronosTimezone(options.timezone)
        : undefined;
    expr.skipRepeatedHour =
      options.skipRepeatedHour !== undefined
        ? options.skipRepeatedHour
        : expr.skipRepeatedHour;
    expr.missingHour = options.missingHour ?? expr.missingHour;

    return expr;
  }

  get warnings() {
    if (!this._warnings) {
      const parsedFields = _parse(this.cronString);
      this._warnings = flatMap(parsedFields, (field) => field.warnings);
    }

    return this._warnings;
  }

  toString() {
    const showTzOpts = !this.timezone || !!this.timezone.zoneName;
    const timezone = Object.entries({
      tz: this.timezone?.toString() ?? "Local",
      skipRepeatedHour: showTzOpts && this.skipRepeatedHour.toString(),
      missingHour: showTzOpts && this.missingHour,
    })
      .map(([key, val]) => val && key + ": " + val)
      .filter((s) => s)
      .join(", ");
    return `${this.cronString} (${timezone})`;
  }

  nextDate(afterDate: Date = new Date()): Date | null {
    const fromCronosDate = CronosDate.fromDate(afterDate, this.timezone);

    if (this.timezone?.fixedOffset !== undefined) {
      return this._next(fromCronosDate).date;
    }

    const fromTimestamp = afterDate.getTime(),
      fromLocalTimestamp = fromCronosDate["toUTCTimestamp"](),
      prevHourLocalTimestamp = CronosDate.fromDate(
        new Date(fromTimestamp - hourinms),
        this.timezone
      )["toUTCTimestamp"](),
      nextHourLocalTimestamp = CronosDate.fromDate(
        new Date(fromTimestamp + hourinms),
        this.timezone
      )["toUTCTimestamp"](),
      nextHourRepeated = nextHourLocalTimestamp - fromLocalTimestamp === 0,
      thisHourRepeated = fromLocalTimestamp - prevHourLocalTimestamp === 0,
      thisHourMissing =
        fromLocalTimestamp - prevHourLocalTimestamp === hourinms * 2;

    if (this.skipRepeatedHour && thisHourRepeated) {
      return this._next(
        fromCronosDate.copyWith({ minute: 59, second: 60 }),
        false
      ).date;
    }
    if (this.missingHour === "offset" && thisHourMissing) {
      const nextDate = this._next(
        fromCronosDate.copyWith({ hour: fromCronosDate.hour - 1 })
      ).date;
      if (!nextDate || nextDate.getTime() > fromTimestamp) return nextDate;
    }

    let { date: nextDate, cronosDate: nextCronosDate } =
      this._next(fromCronosDate);

    if (this.missingHour !== "offset" && nextCronosDate && nextDate) {
      if (this.isSkippedLocalTime(nextCronosDate)) {
        // The instant at which the offset changes (start of the gap).
        const transition = this.gapTransition(nextDate.getTime());
        if (this.missingHour === "insert" && transition > fromTimestamp) {
          return new Date(transition);
        }
        // this.missingHour === 'skip', or the transition was already returned:
        // continue with the first occurrence at or after the end of the gap.
        const gapEnd = CronosDate.fromDate(new Date(transition), this.timezone);
        const afterGap = this._next(gapEnd, false).date;
        if (afterGap && afterGap.getTime() > Math.max(fromTimestamp, transition)) {
          return afterGap;
        }
        return this._next(nextCronosDate.copyWith({ minute: 59, second: 59 }))
          .date;
      }
    }

    if (!this.skipRepeatedHour) {
      if (
        nextHourRepeated &&
        (!nextDate || nextDate.getTime() > fromTimestamp + hourinms)
      ) {
        nextDate = this._next(
          fromCronosDate.copyWith({ minute: 0, second: 0 }),
          false
        ).date;
      }
      if (nextDate && nextDate < afterDate) {
        nextDate = new Date(nextDate.getTime() + hourinms);
      }
    }

    return nextDate;
  }

  private _next(date: CronosDate, after = true) {
    const nextDate = this._nextYear(
      after ? date.copyWith({ second: date.second + 1 }) : date
    );

    return {
      cronosDate: nextDate,
      date: nextDate ? nextDate.toDate(this.timezone) : null,
    };
  }

  /**
   * Whether a local time does not exist because the clock jumped forward.
   */
  private isSkippedLocalTime(date: CronosDate) {
    const roundTrip = CronosDate.fromDate(
      date.toDate(this.timezone),
      this.timezone
    );
    return (
      roundTrip.year !== date.year ||
      roundTrip.month !== date.month ||
      roundTrip.day !== date.day ||
      roundTrip.hour !== date.hour ||
      roundTrip.minute !== date.minute ||
      roundTrip.second !== date.second
    );
  }

  /**
   * Given a timestamp at or after a forward offset change, returns the
   * timestamp of that change.
   */
  private gapTransition(timestamp: number) {
    const offsetAt = (ts: number) =>
      this.timezone
        ? this.timezone["offset"](ts)
        : -new Date(ts).getTimezoneOffset();
    const target = offsetAt(timestamp);
    let hi = timestamp - (timestamp % 1000);
    let lo = hi - 2 * hourinms;
    const limit = hi - 48 * hourinms;
    while (lo > limit && offsetAt(lo) === target) {
      lo -= 2 * hourinms;
    }
    if (offsetAt(lo) === target) return hi;
    // Invariant: offsetAt(lo) !== target, offsetAt(hi) === target
    while (hi - lo > 1000) {
      const mid = lo + Math.floor((hi - lo) / 2000) * 1000;
      if (offsetAt(mid) === target) hi = mid;
      else lo = mid;
    }
    return hi;
  }

  nextNDates(afterDate: Date = new Date(), n: number = 5) {
    const dates = [];

    let lastDate = afterDate;
    for (let i = 0; i < n; i++) {
      const date = this.nextDate(lastDate);
      if (!date) break;
      lastDate = date;
      dates.push(date);
    }

    return dates;
  }

  private _nextYear(fromDate: CronosDate): CronosDate | null {
    let year: number | null = fromDate.year;

    let nextDate = null;

    while (!nextDate) {
      year = this.years.nextYear(year);
      if (year === null) return null;

      nextDate = this._nextMonth(
        year === fromDate.year ? fromDate : new CronosDate(year)
      );

      year++;
    }

    return nextDate;
  }

  private _nextMonth(fromDate: CronosDate): CronosDate | null {
    let nextMonthIndex = findFirstFrom(fromDate.month, this.months);

    let nextDate = null;

    while (!nextDate) {
      const nextMonth = this.months[nextMonthIndex];
      if (nextMonth === undefined) return null;

      nextDate = this._nextDay(
        nextMonth === fromDate.month
          ? fromDate
          : new CronosDate(fromDate.year, nextMonth)
      );

      nextMonthIndex++;
    }

    return nextDate;
  }

  private _nextDay(fromDate: CronosDate): CronosDate | null {
    const days = this.days.getDays(fromDate.year, fromDate.month);

    let nextDayIndex = findFirstFrom(fromDate.day, days);

    let nextDate = null;

    while (!nextDate) {
      const nextDay = days[nextDayIndex];
      if (nextDay === undefined) return null;

      nextDate = this._nextHour(
        nextDay === fromDate.day
          ? fromDate
          : new CronosDate(fromDate.year, fromDate.month, nextDay)
      );

      nextDayIndex++;
    }

    return nextDate;
  }

  private _nextHour(fromDate: CronosDate): CronosDate | null {
    let nextHourIndex = findFirstFrom(fromDate.hour, this.hours);

    let nextDate = null;

    while (!nextDate) {
      const nextHour = this.hours[nextHourIndex];
      if (nextHour === undefined) return null;

      nextDate = this._nextMinute(
        nextHour === fromDate.hour
          ? fromDate
          : new CronosDate(
              fromDate.year,
              fromDate.month,
              fromDate.day,
              nextHour
            )
      );

      nextHourIndex++;
    }

    return nextDate;
  }

  private _nextMinute(fromDate: CronosDate): CronosDate | null {
    let nextMinuteIndex = findFirstFrom(fromDate.minute, this.minutes);

    let nextDate = null;

    while (!nextDate) {
      const nextMinute = this.minutes[nextMinuteIndex];
      if (nextMinute === undefined) return null;

      nextDate = this._nextSecond(
        nextMinute === fromDate.minute
          ? fromDate
          : new CronosDate(
              fromDate.year,
              fromDate.month,
              fromDate.day,
              fromDate.hour,
              nextMinute
            )
      );

      nextMinuteIndex++;
    }

    return nextDate;
  }

  private _nextSecond(fromDate: CronosDate): CronosDate | null {
    const nextSecondIndex = findFirstFrom(fromDate.second, this.seconds),
      nextSecond = this.seconds[nextSecondIndex];

    if (nextSecond === undefined) return null;

    return fromDate.copyWith({ second: nextSecond });
  }
}
