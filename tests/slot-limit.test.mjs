// Heavy slots per computer (lib/slot-limit.ts): the limit in force and the numbers a person may choose.
// Run: node --test --experimental-strip-types tests/slot-limit.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { slotLimit, validSlots } from '../lib/slot-limit.ts';

test('the limit is the computer setting, else 2, kept between 1 and 10', () => {
  assert.equal(slotLimit(undefined), 2);
  assert.equal(slotLimit(5), 5);
  assert.equal(slotLimit(0), 1);
  assert.equal(slotLimit(99), 10);
});

test('only a whole number from 1 to 10 can be chosen', () => {
  assert.equal(validSlots(1), true);
  assert.equal(validSlots(10), true);
  for (const n of [0, 11, 2.5, '3', NaN]) assert.equal(validSlots(n), false, String(n));
});
