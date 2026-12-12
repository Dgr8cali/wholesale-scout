import { describe, expect, it } from "vitest";
import { parseKeepaProduct } from "../keepa/client";
import { detectAlerts, gainedSince, historyDays, newLowRatings, weeklyReviews } from "./tracker";

const at = (d: string, h = 12) => Date.parse(`${d}T${String(h).padStart(2, "0")}:00:00Z`);
const toKeepa = (ms: number) => ms / 60_000 - 21_564_000;

describe("Keepa's rating history", () => {
  it("rating=1 brings the star rating's history (÷10) and the ratings count's", () => {
    const p = parseKeepaProduct({ asin: "B0TEST0001", csv: Object.assign([], { 16: [toKeepa(at("2026-11-01")), 45, toKeepa(at("2026-11-20")), 44], 17: [toKeepa(at("2026-11-01")), 120, toKeepa(at("2026-11-20")), 125] }) } as never, Date.now(), false);
    expect(p.ratingHistory).toEqual([[at("2026-11-01"), 4.5], [at("2026-11-20"), 4.4]]);
    expect(p.series.reviewCount).toEqual([[at("2026-11-01"), 120], [at("2026-11-20"), 125]]);
    expect([p.ratingNow, p.reviewsNow]).toEqual([4.4, 125]);
  });

  it("becomes one row a UK day, carrying the last value forward, up to the day before today", () => {
    const days = historyDays([[at("2026-11-01"), 4.5], [at("2026-11-03"), 4.4]], [[at("2026-11-01"), 10], [at("2026-11-02", 23), 12]], "2026-11-05");
    expect(days).toEqual([
      { day: "2026-11-01", rating: 4.5, ratings: 10 },
      { day: "2026-11-02", rating: 4.5, ratings: 12 }, // 23:00 UTC in November is still the 2nd in the UK
      { day: "2026-11-03", rating: 4.4, ratings: 12 },
      { day: "2026-11-04", rating: 4.4, ratings: 12 },
    ]);
    expect(historyDays([], [], "2026-11-05")).toEqual([]);
  });

  it("uses UK days in summer: 23:30 UTC is the next day", () => {
    expect(historyDays([], [[Date.parse("2026-07-01T23:30:00Z"), 5]], "2026-07-04")[0]).toEqual({ day: "2026-07-02", rating: null, ratings: 5 });
  });
});

describe("alerts", () => {
  const d = (day: string, rating: number | null, ratings: number | null) => ({ day, rating, ratings });

  it("a star rating down 0.1 or more", () => {
    expect(detectAlerts(d("2026-12-10", 4.6, 50), d("2026-12-11", 4.5, 50))).toEqual([{ kind: "rating_drop", detail: "Star rating fell from 4.6 to 4.5 (2026-12-10 → 2026-12-11)." }]);
    expect(detectAlerts(d("2026-12-10", 4.6, 50), d("2026-12-11", 4.6, 51))).toEqual([]);
    expect(detectAlerts(null, d("2026-12-11", 3, 5))).toEqual([]);
  });

  it("a new 1- or 2-star rating: only when the rating and count leave no other way", () => {
    // 10 ratings at 5.0, one more and 4.6: the new one is at most 4.65·11 − 4.95·10 = 1.65 → 1 star.
    expect(newLowRatings(d("a", 5, 10), d("b", 4.6, 11))).toBe(true);
    // 4.5 → 4.4 with one more of 20: at most 4.45·21 − 4.45·20 = 4.45, could be 3 or 4 stars: not flagged.
    expect(newLowRatings(d("a", 4.5, 20), d("b", 4.4, 21))).toBe(false);
    // Two more, and the sum can't reach 5 + 3: one is 1 or 2 stars.
    expect(newLowRatings(d("a", 5, 8), d("b", 4.5, 10))).toBe(true);
    // No new ratings, or nothing known: nothing.
    expect(newLowRatings(d("a", 5, 10), d("b", 4.0, 10))).toBe(false);
    expect(newLowRatings(d("a", null, 10), d("b", 4.0, 11))).toBe(false);
    const alerts = detectAlerts(d("2026-12-10", 5, 10), d("2026-12-11", 4.6, 11));
    expect(alerts.map((a) => a.kind)).toEqual(["rating_drop", "low_rating"]);
    expect(alerts[1].detail).toBe("A new rating took the rating from 5.0 to 4.6: at least one is 1 or 2 stars (2026-12-10 → 2026-12-11).");
  });
});

describe("requests sent vs ratings gained, per week", () => {
  const days = [
    { day: "2026-11-29", rating: 4.5, ratings: 10 }, // Sunday before the week of 30 Nov
    { day: "2026-12-03", rating: 4.5, ratings: 12 },
    { day: "2026-12-06", rating: 4.6, ratings: 13 }, // the week's last day
    { day: "2026-12-09", rating: 4.6, ratings: 15 },
  ];
  it("counts requests by the week they were sent and ratings by the count at the week's ends", () => {
    const weeks = weeklyReviews(days, ["2026-11-30T10:05:00Z", "2026-12-02T10:05:00Z", "2026-12-08T10:05:00Z", "2026-12-07T00:30:00Z"], new Date("2026-12-11T12:00:00Z"), 3);
    expect(weeks).toEqual([
      { week: "2026-12-07", requestsSent: 2, ratingsGained: 2, ratingChange: 0, ratingsAtEnd: 15, ratingAtEnd: 4.6 },
      { week: "2026-11-30", requestsSent: 2, ratingsGained: 3, ratingChange: 0.1, ratingsAtEnd: 13, ratingAtEnd: 4.6 },
      { week: "2026-11-23", requestsSent: 0, ratingsGained: null, ratingChange: null, ratingsAtEnd: 10, ratingAtEnd: 4.5 },
    ]);
  });

  it("ratings gained since the first request: now less the count the day before", () => {
    expect(gainedSince(days, "2026-12-02T10:00:00Z")).toEqual({ from: "2026-12-02", before: 10, now: 15, gained: 5 });
    expect(gainedSince(days, null)).toEqual({ from: null, before: null, now: null, gained: null });
  });
});
