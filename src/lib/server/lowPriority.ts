/**
 * Big background reads at low priority (Step 7.8). The app runs in one Node process on a server it
 * shares with KaliStudio, so `nice` on the process would slow the whole app. Instead a long read paces
 * itself: after each slice of work it sleeps for as long as it worked (a 50% duty cycle), so another
 * process gets the CPU at least half the time, and the read runs only at night (02:00–05:00 UK).
 * measureRun records the read's peak memory and CPU time for the report.
 */

export interface PacerOpts {
  /** Characters of work between pauses. */
  everyChars?: number;
  /** Share of wall time spent working (0.5: sleep as long as it worked). */
  duty?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Call after each piece of work with its size; it sleeps once a slice is done. pausedMs: the total slept. */
export function makePacer(o: PacerOpts = {}) {
  const every = o.everyChars ?? 8 * 1024 * 1024;
  const duty = Math.min(1, Math.max(0.05, o.duty ?? 0.5));
  const now = o.now ?? (() => performance.now());
  const sleep = o.sleep ?? realSleep;
  let since = now(), chars = 0;
  const p = async (n: number) => {
    chars += n;
    if (chars < every) return;
    const busy = now() - since;
    const rest = duty >= 1 ? 0 : (busy * (1 - duty)) / duty;
    chars = 0;
    if (rest > 0) { p.pausedMs += rest; await sleep(rest); }
    since = now();
  };
  p.pausedMs = 0;
  return p;
}

export interface RunStats { peakRssMb: number; rssBeforeMb: number; cpuMs: number; wallMs: number }

/**
 * Runs fn and measures the process while it does: peak resident memory (sampled every second and at
 * the end), CPU time (user + system, the whole process: other requests in that time count too) and
 * wall time.
 */
export async function measureRun<T>(fn: () => Promise<T>, sampleMs = 1000): Promise<{ result: T; stats: RunStats }> {
  const mb = (b: number) => Math.round((b / 1024 / 1024) * 10) / 10;
  const before = process.memoryUsage().rss;
  let peak = before;
  const timer = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss); }, sampleMs);
  timer.unref?.();
  const cpu0 = process.cpuUsage(), t0 = performance.now();
  try {
    const result = await fn();
    peak = Math.max(peak, process.memoryUsage().rss);
    const cpu = process.cpuUsage(cpu0);
    return { result, stats: { peakRssMb: mb(peak), rssBeforeMb: mb(before), cpuMs: Math.round((cpu.user + cpu.system) / 1000), wallMs: Math.round(performance.now() - t0) } };
  } finally {
    clearInterval(timer);
  }
}
