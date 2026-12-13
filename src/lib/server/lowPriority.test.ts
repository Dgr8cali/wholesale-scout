import { describe, expect, it } from "vitest";
import { makePacer, measureRun } from "./lowPriority";

describe("low-priority reads (Step 7.8)", () => {
  it("sleeps as long as it worked after each slice (50% duty)", async () => {
    let t = 0;
    const slept: number[] = [];
    const pace = makePacer({ everyChars: 100, now: () => t, sleep: async (ms) => { slept.push(ms); t += ms; } });
    t += 40; await pace(60);   // 60 chars: no pause yet
    t += 40; await pace(60);   // 120: 80 ms of work → 80 ms rest
    t += 10; await pace(100);  // 10 ms of work → 10 ms rest
    expect(slept).toEqual([80, 10]);
    expect(pace.pausedMs).toBe(90);
  });

  it("a 25% duty rests three times the work", async () => {
    let t = 0;
    const slept: number[] = [];
    const pace = makePacer({ everyChars: 1, duty: 0.25, now: () => t, sleep: async (ms) => { slept.push(ms); } });
    t += 10; await pace(1);
    expect(slept).toEqual([30]);
  });

  it("measures peak memory, CPU and wall time around a run", async () => {
    const { result, stats } = await measureRun(async () => { const a = new Array(200_000).fill(1); return a.length; }, 5);
    expect(result).toBe(200_000);
    expect(stats.peakRssMb).toBeGreaterThanOrEqual(stats.rssBeforeMb);
    expect(stats.cpuMs).toBeGreaterThanOrEqual(0);
    expect(stats.wallMs).toBeGreaterThanOrEqual(0);
  });
});
