import { describe, expect, it } from 'vitest';
import { formatUpdatedAt } from '../../lib/format.ts';

const NOW = new Date('2026-03-10T15:00:00Z');

describe('formatUpdatedAt', () => {
  it('labels same-day timestamps as Today', () => {
    expect(formatUpdatedAt('2026-03-10T13:32:00Z', NOW)).toBe('Today, 13:32');
  });

  it('labels the previous day as Yesterday', () => {
    expect(formatUpdatedAt('2026-03-09T09:14:00Z', NOW)).toBe('Yesterday, 09:14');
  });

  it('uses the weekday within the last week', () => {
    expect(formatUpdatedAt('2026-03-06T11:03:00Z', NOW)).toBe('Friday, 11:03');
  });

  it('falls back to a date for older timestamps', () => {
    expect(formatUpdatedAt('2026-02-01T08:00:00Z', NOW)).toMatch(/Feb/);
  });

  it('handles invalid input', () => {
    expect(formatUpdatedAt('not-a-date', NOW)).toBe('Unknown');
  });
});
