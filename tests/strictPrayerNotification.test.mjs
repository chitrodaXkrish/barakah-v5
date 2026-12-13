import test from 'node:test';
import assert from 'node:assert/strict';
import { isExpiredStrictPrayerNotification } from '../src/lib/strictPrayerNotification.ts';

const prayerExtra = (scheduledAtEpochMs, more = {}) => ({
  source: 'barakah-prayer-times',
  scheduledAtEpochMs,
  scheduledMinuteOfDay: 330,
  strictWindowMs: 120_000,
  prayerDate: '2026-12-13',
  timeZone: 'Asia/Dubai',
  ...more,
});

const formatTimeInZone = (timeZone, epochMs) => new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(epochMs));

const assertTimezoneTimestampAccepted = (zone, scheduledAtEpochMs, deviceZone, deviceTime) => {
  const localParts = formatTimeInZone(zone, scheduledAtEpochMs);
  assert.equal(localParts, '05:30');
  if (deviceZone && deviceTime) assert.equal(formatTimeInZone(deviceZone, scheduledAtEpochMs), deviceTime);
  assert.equal(isExpiredStrictPrayerNotification(prayerExtra(scheduledAtEpochMs), scheduledAtEpochMs + 60_000), false);
};

test('Mumbai device and Mumbai prayer location use the absolute scheduled instant', () => {
  assertTimezoneTimestampAccepted('Asia/Kolkata', Date.parse('2026-12-13T00:00:00Z'), 'Asia/Kolkata', '05:30');
});

test('Mumbai device and Dubai prayer location use Dubai 05:30, not Mumbai 05:30', () => {
  assertTimezoneTimestampAccepted('Asia/Dubai', Date.parse('2026-12-13T01:30:00Z'), 'Asia/Kolkata', '07:00');
});

test('Mumbai device and London prayer location use London 05:30', () => {
  assertTimezoneTimestampAccepted('Europe/London', Date.parse('2026-12-13T05:30:00Z'), 'Asia/Kolkata', '11:00');
});

test('Dubai device and Mumbai prayer location use Mumbai 05:30', () => {
  assertTimezoneTimestampAccepted('Asia/Kolkata', Date.parse('2026-12-13T00:00:00Z'), 'Asia/Dubai', '04:00');
});

test('a prayer notification arriving inside its two-minute window is accepted', () => {
  const scheduledAt = Date.parse('2026-12-13T01:30:00Z');
  assert.equal(isExpiredStrictPrayerNotification(prayerExtra(scheduledAt), scheduledAt + 119_999), false);
});

test('a prayer notification arriving more than two minutes late is expired', () => {
  const scheduledAt = Date.parse('2026-12-13T01:30:00Z');
  assert.equal(isExpiredStrictPrayerNotification(prayerExtra(scheduledAt), scheduledAt + 120_001), true);
});

test('a prayer notification up to 30 seconds in the future is accepted', () => {
  const scheduledAt = Date.parse('2026-12-13T01:30:00Z');
  assert.equal(isExpiredStrictPrayerNotification(prayerExtra(scheduledAt), scheduledAt - 30_000), false);
  assert.equal(isExpiredStrictPrayerNotification(prayerExtra(scheduledAt), scheduledAt - 30_001), true);
});

test('legacy prayer metadata retains device-local minute-of-day validation', () => {
  const now = new Date(2026, 5, 1, 5, 31, 0, 0);
  assert.equal(isExpiredStrictPrayerNotification({
    source: 'barakah-prayer-times',
    scheduledMinuteOfDay: 330,
    strictWindowMs: 120_000,
  }, now.getTime()), false);
});

test('ordinary push notifications bypass strict prayer validation', () => {
  assert.equal(isExpiredStrictPrayerNotification({
    source: 'fcm',
    scheduledAtEpochMs: Number.NaN,
  }, Date.now()), false);
});
