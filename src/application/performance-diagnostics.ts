const STORAGE_KEY = 'caelestia-ink-performance-diagnostics';

interface DurationMetric {
  count: number;
  totalMs: number;
  maxMs: number;
  lastMs: number;
}

export interface PerformanceSnapshot {
  enabled: boolean;
  capturedAt: string;
  counters: Record<string, number>;
  gauges: Record<string, number>;
  durations: Record<string, DurationMetric & { meanMs: number }>;
}

/**
 * Opt-in production diagnostics for tab-transition stalls. Disabled operation is one boolean
 * branch and does not call performance.now(). Enable from DevTools with:
 * `window.caelestiaInkPerformance.enable()`, reproduce, then call `.snapshot()`.
 */
class PerformanceDiagnostics {
  private enabled = false;
  private counters = new Map<string, number>();
  private gauges = new Map<string, number>();
  private durations = new Map<string, DurationMetric>();

  constructor() {
    try {
      this.enabled = window.localStorage?.getItem(STORAGE_KEY) === '1';
    } catch {
      this.enabled = false;
    }
  }

  begin(): number {
    return this.enabled ? performance.now() : -1;
  }

  end(name: string, started: number): void {
    if (!this.enabled || started < 0) return;
    const elapsed = performance.now() - started;
    const metric = this.durations.get(name) ?? { count: 0, totalMs: 0, maxMs: 0, lastMs: 0 };
    metric.count++;
    metric.totalMs += elapsed;
    metric.maxMs = Math.max(metric.maxMs, elapsed);
    metric.lastMs = elapsed;
    this.durations.set(name, metric);
  }

  count(name: string, amount = 1): void {
    if (!this.enabled) return;
    this.counters.set(name, (this.counters.get(name) ?? 0) + amount);
  }

  gauge(name: string, value: number): void {
    if (!this.enabled) return;
    this.gauges.set(name, value);
  }

  expose(win: Window): void {
    Object.defineProperty(win, 'caelestiaInkPerformance', {
      configurable: true,
      value: {
        enable: () => {
          this.enabled = true;
          try { win.localStorage?.setItem(STORAGE_KEY, '1'); } catch { /* read-only host */ }
          this.reset();
        },
        disable: () => {
          this.enabled = false;
          try { win.localStorage?.removeItem(STORAGE_KEY); } catch { /* read-only host */ }
        },
        reset: () => this.reset(),
        snapshot: () => this.snapshot(),
      },
    });
  }

  reset(): void {
    this.counters.clear();
    this.gauges.clear();
    this.durations.clear();
  }

  snapshot(): PerformanceSnapshot {
    const durations: PerformanceSnapshot['durations'] = {};
    for (const [name, metric] of this.durations) {
      durations[name] = {
        ...metric,
        meanMs: metric.count > 0 ? metric.totalMs / metric.count : 0,
      };
    }
    return {
      enabled: this.enabled,
      capturedAt: new Date().toISOString(),
      counters: Object.fromEntries(this.counters),
      gauges: Object.fromEntries(this.gauges),
      durations,
    };
  }
}

export const performanceDiagnostics = new PerformanceDiagnostics();
