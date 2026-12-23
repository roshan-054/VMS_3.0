import { test } from 'node:test';
import assert from 'node:assert/strict';
import { monthCells, orderedRange, rangePresets } from '../src/lib/dateRange.ts';

test('days can be clicked in either order', () => {
  assert.deepEqual(orderedRange('2026-12-20', '2026-12-05'), { from: '2026-12-05', to: '2026-12-20' });
  assert.deepEqual(orderedRange('2026-12-31', '2027-01-02'), { from: '2026-12-31', to: '2027-01-02' });
});
test('month grid starts under the right weekday', () => {
  const dec = monthCells(2026, 11); // 1 Dec 2026 is a Tuesday
  assert.deepEqual(dec.slice(0, 3), [null, null, '2026-12-01']);
  assert.equal(dec.at(-1), '2026-12-31');
  assert.equal(monthCells(2028, 1).at(-1), '2028-02-29');
});
test('presets use local days and cross the year', () => {
  const p = Object.fromEntries(rangePresets(new Date(2027, 0, 1, 0, 30)).map(({ label, from, to }) => [label, [from, to]]));
  assert.deepEqual(p, {
    Today: ['2027-01-01', '2027-01-01'], Yesterday: ['2026-12-31', '2026-12-31'],
    'Last 7 days': ['2026-12-26', '2027-01-01'], 'This month': ['2027-01-01', '2027-01-01'],
  });
});
