import { describe, expect, it } from "vitest";
import { jobLine, retryDelayS, type JobStatus } from "./jobStatus";

const NOW = new Date("2026-12-13T23:45:00Z");
const base: JobStatus = { job: "market_share", lastTickAt: "2026-12-13T23:41:00Z", outcome: "failed", httpStatus: 400, amazonCode: "400016", message: "fields must contain exactly one time-related dimension (e.g. date.value)", retries: 0, nextRetryAt: null, detail: "week of 6 Dec" };

describe("job status line", () => {
  it("shows the time, outcome, Amazon's status, code and words", () => {
    expect(jobLine(base, NOW)).toBe("Last check 23:41: failed (400 / 400016): fields must contain exactly one time-related dimension (e.g. date.value) · week of 6 Dec.");
  });
  it("shows the retry count and the next try", () => {
    expect(jobLine({ ...base, outcome: "retrying", httpStatus: 429, amazonCode: null, message: "Too Many Requests", retries: 2, nextRetryAt: "2026-12-13T23:43:00Z", detail: null }, NOW))
      .toBe("Last check 23:41: retrying (429): Too Many Requests. Retry 2, next at 23:43.");
  });
  it("a week Amazon hasn't published: waiting, day N of 7, with the next daily try", () => {
    expect(jobLine({ ...base, job: "brand_analytics", outcome: "waiting", httpStatus: null, amazonCode: null, message: "waiting for Amazon (day 2 of 7): sqp week of 2026-12-06 not published yet", nextRetryAt: "2026-12-15T00:11:00Z", detail: null }, NOW))
      .toBe("Last check 23:41: waiting: waiting for Amazon (day 2 of 7): sqp week of 2026-12-06 not published yet. Next try 15 Dec 00:11.");
  });
  it("says when a job hasn't run", () => expect(jobLine(null)).toBe("Not run yet."));
  it("backs off 1, 2, 4 … minutes, honours Retry-After, caps at an hour", () => {
    expect([1, 2, 3].map((n) => retryDelayS(n))).toEqual([60, 120, 240]);
    expect(retryDelayS(1, 300)).toBe(300);
    expect(retryDelayS(20)).toBe(3600);
  });
});
