import { describe, expect, it } from 'vitest';
import {
  isDrawingPointer,
  isInContact,
  pressureOf,
  strokeSamples,
  type PointerSampleLike,
} from '../src/core/pointer-samples';

function sample(over: Partial<PointerSampleLike> = {}): PointerSampleLike {
  return {
    pointerType: 'pen',
    buttons: 1,
    pressure: 0.5,
    clientX: 10,
    clientY: 20,
    ...over,
  };
}

describe('drawing pointers', () => {
  it('draws with pen, mouse and devices Chromium reports without a type', () => {
    expect(isDrawingPointer('pen')).toBe(true);
    expect(isDrawingPointer('mouse')).toBe(true);
    expect(isDrawingPointer('')).toBe(true);
  });

  it('keeps touch for navigation only', () => {
    expect(isDrawingPointer('touch')).toBe(false);
  });
});

describe('contact detection', () => {
  it('treats a pen hovering without buttons or pressure as out of contact', () => {
    expect(isInContact(sample({ buttons: 0, pressure: 0 }))).toBe(false);
  });

  it('keeps pen samples that press a button even without pressure', () => {
    expect(isInContact(sample({ buttons: 1, pressure: 0 }))).toBe(true);
  });

  it('accepts mouse-classified tablets in contact, including those without pressure', () => {
    expect(isInContact(sample({ pointerType: 'mouse', buttons: 1, pressure: 0 }))).toBe(true);
    expect(isInContact(sample({ pointerType: 'mouse', buttons: 0, pressure: 0.42 }))).toBe(true);
    expect(isInContact(sample({ pointerType: 'mouse', buttons: 0, pressure: 0 }))).toBe(false);
  });

  it('rejects hover with the barrel button held and excludes touch samples', () => {
    expect(isInContact(sample({ buttons: 2, pressure: 0 }))).toBe(false);
    expect(isInContact(sample({ pointerType: 'touch' }))).toBe(false);
  });
});

describe('pressure', () => {
  it('keeps the real pressure reported by the tablet', () => {
    expect(pressureOf(sample({ pressure: 0.42 }))).toBeCloseTo(0.42);
  });

  it('falls back to a neutral value when the device reports none', () => {
    expect(pressureOf(sample({ pressure: 0 }))).toBe(0.5);
    expect(pressureOf(sample({ pressure: Number.NaN }))).toBe(0.5);
  });

  it('clamps out-of-range pressure', () => {
    expect(pressureOf(sample({ pressure: 3 }))).toBe(1);
  });
});

describe('stroke samples', () => {
  it('uses the event itself when the browser reports no coalesced samples', () => {
    const event = sample({ getCoalescedEvents: () => [] });
    expect(strokeSamples(event, true)).toEqual([event]);
  });

  it('uses the event itself when getCoalescedEvents throws', () => {
    const event = sample({ getCoalescedEvents: () => { throw new Error('InvalidStateError'); } });
    expect(strokeSamples(event, true)).toEqual([event]);
  });

  it('uses the event itself when the method is missing', () => {
    const event = sample();
    expect(strokeSamples(event, true)).toEqual([event]);
  });

  it('keeps coalesced samples in order', () => {
    const a = sample({ clientX: 1 });
    const b = sample({ clientX: 2, pressure: 0.8 });
    expect(strokeSamples(sample({ getCoalescedEvents: () => [a, b] }), true)).toEqual([a, b]);
  });

  it('ignores coalesced samples when high fidelity is off', () => {
    const event = sample({ getCoalescedEvents: () => [sample({ clientX: 1 })] });
    expect(strokeSamples(event, false)).toEqual([event]);
  });

  it('drops hover samples so the pen only draws while touching', () => {
    const hover = sample({ buttons: 0, pressure: 0 });
    const touch = sample({ buttons: 1, pressure: 0.3 });
    const event = sample({ getCoalescedEvents: () => [hover, touch] });
    expect(strokeSamples(event, true)).toEqual([touch]);
  });
});
