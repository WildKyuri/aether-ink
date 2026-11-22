import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PAGE_GUIDE,
  PAGE_UNITS_PER_MM,
  pageGuideBounds,
  pageGuideLines,
  pageSize,
  validatePageGuide,
} from '../src/domain/page-guide';

describe('page guides', () => {
  it('preserves physical A4 and Letter proportions in monitor-independent logical units', () => {
    expect(PAGE_UNITS_PER_MM).toBe(4);
    expect(pageSize('a4-portrait')).toEqual({ width: 840, height: 1188 });
    expect(pageSize('letter-portrait')).toEqual({ width: 863.6, height: 1117.6 });
    expect(pageSize('a4-portrait')!.width / pageSize('a4-portrait')!.height)
      .toBeCloseTo(210 / 297, 10);
    expect(pageSize('letter-portrait')!.width / pageSize('letter-portrait')!.height)
      .toBeCloseTo(8.5 / 11, 10);
  });

  it('creates page, margin, header, cue, notes and summary divisions for Cornell', () => {
    const lines = pageGuideLines(DEFAULT_PAGE_GUIDE);

    expect(lines.filter((line) => line.kind === 'page')).toHaveLength(4);
    expect(lines.filter((line) => line.kind === 'margin')).toHaveLength(4);
    expect(lines.filter((line) => line.kind === 'section')).toHaveLength(3);
  });

  it('uses no bounds or lines for free canvas and hidden guides', () => {
    expect(pageGuideBounds({ ...DEFAULT_PAGE_GUIDE, mode: 'free' })).toBeNull();
    expect(pageGuideLines({ ...DEFAULT_PAGE_GUIDE, visible: false })).toEqual([]);
  });

  it('validates modes and finite configurable Cornell proportions', () => {
    expect(validatePageGuide({ mode: 'evil' })).toBeUndefined();
    expect(validatePageGuide({
      mode: 'a4-cornell',
      visible: true,
      cornell: { header: Number.NaN, cue: 0.3, summary: Infinity, margin: 0.04 },
    })).toEqual({
      mode: 'a4-cornell',
      visible: true,
      cornell: { header: 0.12, cue: 0.3, summary: 0.18, margin: 0.04 },
    });
  });
});
