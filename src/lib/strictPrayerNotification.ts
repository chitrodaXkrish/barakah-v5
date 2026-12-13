const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;
const STRICT_EARLY_TOLERANCE_MS = 30 * 1000;

/** Returns whether a Barakah prayer notification is outside its history window. */
export const isExpiredStrictPrayerNotification = (
  extra: Record<string, unknown> | null | undefined,
  nowMs = Date.now(),
) => {
  if (extra?.source !== 'barakah-prayer-times') return false;

  const strictWindowMs = Number(extra.strictWindowMs);
  if (!Number.isFinite(strictWindowMs)) return false;

  if (Object.prototype.hasOwnProperty.call(extra, 'scheduledAtEpochMs')) {
    const scheduledAtEpochMs = Number(extra.scheduledAtEpochMs);
    if (!Number.isFinite(scheduledAtEpochMs)) return true;
    return nowMs < scheduledAtEpochMs - STRICT_EARLY_TOLERANCE_MS ||
      nowMs > scheduledAtEpochMs + strictWindowMs;
  }

  // Legacy prayer notifications stored only a device-local minute of day.
  const scheduledMinuteOfDay = Number(extra.scheduledMinuteOfDay);
  if (!Number.isFinite(scheduledMinuteOfDay)) return false;

  const todayStart = new Date(nowMs);
  todayStart.setHours(0, 0, 0, 0);
  const scheduledTimes = [-1, 0, 1].map((dayOffset) => (
    todayStart.getTime() +
    dayOffset * TWENTY_FOUR_HOURS_MS +
    scheduledMinuteOfDay * 60 * 1000
  ));

  return !scheduledTimes.some((scheduledAt) => (
    nowMs >= scheduledAt - STRICT_EARLY_TOLERANCE_MS &&
    nowMs <= scheduledAt + strictWindowMs
  ));
};
