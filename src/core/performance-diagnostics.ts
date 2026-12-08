interface DurationMetric {
  count: number;
  totalMs: number;
  maxMs: number;
  lastMs: number;
}

/**
 * Opt-in diagnostics for render and persistence timings. Disabled, every method is one boolean
 * check. Enable from DevTools with `window.aetherInkPerformance.enable()`.
 */
class PerformanceDiagnostics {
  private enabled = false;
  private counters = new Map<string, number>();
  private gauges = new Map<string, number>();
  private durations = new Map<string, DurationMetric>();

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

  enable(): void {
    this.enabled = true;
  }

  reset(): void {
    this.counters.clear();
    this.gauges.clear();
    this.durations.clear();
  }

  snapshot(): Record<string, unknown> {
    return {
      enabled: this.enabled,
      counters: Object.fromEntries(this.counters),
      gauges: Object.fromEntries(this.gauges),
      durations: Object.fromEntries(this.durations),
    };
  }
}

export const performanceDiagnostics = new PerformanceDiagnostics();
