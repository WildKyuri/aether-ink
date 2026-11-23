import { afterEach, describe, expect, it, vi } from 'vitest';
import { performanceDiagnostics } from '../src/application/performance-diagnostics';

describe('performance diagnostics', () => {
  afterEach(() => {
    const api = (window as any).caelestiaInkPerformance;
    api?.disable();
    performanceDiagnostics.reset();
    vi.restoreAllMocks();
  });

  it('is opt-in and reports counters, gauges and measured durations on demand', () => {
    performanceDiagnostics.expose(window);
    const api = (window as any).caelestiaInkPerformance;
    api.enable();
    vi.spyOn(performance, 'now')
      .mockReturnValueOnce(10)
      .mockReturnValueOnce(15);

    const started = performanceDiagnostics.begin();
    performanceDiagnostics.count('render.calls', 3);
    performanceDiagnostics.gauge('surfaces.registered', 2);
    performanceDiagnostics.end('render.duration', started);
    const snapshot = api.snapshot();

    expect(snapshot.enabled).toBe(true);
    expect(snapshot.counters['render.calls']).toBe(3);
    expect(snapshot.gauges['surfaces.registered']).toBe(2);
    expect(snapshot.durations['render.duration']).toMatchObject({
      count: 1,
      totalMs: 5,
      maxMs: 5,
      meanMs: 5,
    });
  });

  it('collects nothing after diagnostics are disabled', () => {
    performanceDiagnostics.expose(window);
    const api = (window as any).caelestiaInkPerformance;
    api.disable();

    performanceDiagnostics.count('toolbar.route.calls');
    performanceDiagnostics.gauge('surfaces.registered', 3);
    const snapshot = api.snapshot();

    expect(snapshot.enabled).toBe(false);
    expect(snapshot.counters).toEqual({});
    expect(snapshot.gauges).toEqual({});
  });
});
