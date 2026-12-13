import { Capacitor } from '@capacitor/core';
import {
  LocalNotifications,
  type LocalNotificationSchema,
} from '@capacitor/local-notifications';
import { fetchNotificationPrayerDay } from '@/lib/islamicPrayerTimes';

export interface PrayerNotificationTime {
  key: string;
  label: string;
  h: number;
  m: number;
}

export interface PrayerNotificationPreview {
  id: string;
  title: string;
  body: string;
  timeLabel: string;
  at: Date;
}

const CHANNEL_ID = 'prayer-times';
const NOTIFICATION_GROUP = 'barakah-prayer-times';
const MAX_PENDING_PRAYER_NOTIFICATIONS = 64;
const SCHEDULING_DAYS = 4;
export const PRAYER_NOTIFICATION_TIMEZONE_KEY = 'barakah_prayer_notification_timezone';
const PERMISSION_PROMPTED_KEY = 'barakah_prayer_notification_permission_prompted_v1';
const PRE_PRAYER_MINUTES = 5;
const AFTER_PRAYER_MINUTES = 30;
const TAHAJJUD_BEFORE_FAJR_MINUTES = 90;
const STRICT_NOTIFICATION_WINDOW_MS = 2 * 60 * 1000;

type NotificationKind = 'pre' | 'time' | 'after';

const notificationId = (index: number, kind: NotificationKind) =>
  7000 + index * 3 + (kind === 'pre' ? 0 : kind === 'time' ? 1 : 2);

const tahajjudNotificationId = 7999;

const LEGACY_PRAYER_IDS = [
  ...Array.from({ length: 6 }).flatMap((_, index) => [
    { id: notificationId(index, 'pre') },
    { id: notificationId(index, 'time') },
    { id: notificationId(index, 'after') },
  ]),
  { id: tahajjudNotificationId },
];
const MANAGED_PRAYER_IDS_KEY = 'barakah_prayer_notification_ids_v1';
let prayerScheduleQueue: Promise<void> = Promise.resolve();

const serializePrayerSchedule = <T,>(operation: () => Promise<T>) => {
  const result = prayerScheduleQueue.then(operation, operation);
  prayerScheduleQueue = result.then(() => undefined, () => undefined);
  return result;
};

const readManagedPrayerIds = () => {
  try {
    const ids = JSON.parse(localStorage.getItem(MANAGED_PRAYER_IDS_KEY) || '[]');
    return Array.isArray(ids) ? ids.filter((id): id is number => Number.isInteger(id)) : [];
  } catch {
    return [];
  }
};

const shiftMinutes = (h: number, m: number, deltaMinutes: number) => {
  const total = (h * 60 + m + deltaMinutes + 24 * 60) % (24 * 60);
  return {
    h: Math.floor(total / 60),
    m: total % 60,
  };
};

const subtractMinutes = (h: number, m: number, minutes: number) =>
  shiftMinutes(h, m, -minutes);

const nextDateForTime = (h: number, m: number, now: Date) => {
  const next = new Date(now);
  next.setHours(h, m, 0, 0);

  if (next <= now) {
    next.setDate(next.getDate() + 1);
  }

  return next;
};

const formatPreviewTime = (date: Date, now: Date) => {
  const isToday = date.toDateString() === now.toDateString();
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const isTomorrow = date.toDateString() === tomorrow.toDateString();
  const time = date.toLocaleTimeString([], {
    hour: 'numeric',
    minute: '2-digit',
  });

  if (isToday) return `Today, ${time}`;
  if (isTomorrow) return `Tomorrow, ${time}`;
  return `${date.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${time}`;
};

const notificationExtraFor = (
  prayer: PrayerNotificationTime | { key: string; label: string },
  kind: NotificationKind | 'tahajjud',
  h: number,
  m: number,
  at: Date,
) => ({
  source: 'barakah-prayer-times',
  prayerKey: prayer.key,
  prayerLabel: prayer.label,
  kind,
  scheduledMinuteOfDay: h * 60 + m,
  scheduledAtEpochMs: at.getTime(),
  strictWindowMs: STRICT_NOTIFICATION_WINDOW_MS,
});

const prayerCopy = {
  fajr: {
    pre: {
      title: '🌙 FAJR',
      body: "Wake up for what your heart needs. 🌄\nFajr is almost here. Hayya 'alal-falah.",
    },
    time: {
      title: '🌙 FAJR',
      body: "Your morning starts now. 🌙\nIt's time for Fajr.",
    },
  },
  dhuhr: {
    pre: {
      title: '☀️ ZUHR',
      body: 'Your dunya can wait a few minutes. ⏳\nZuhr is coming. Make time for Allah.',
    },
    time: {
      title: '☀️ ZUHR',
      body: "Pause the dunya. ⏸️\nIt's time for Zuhr.",
    },
  },
  asr: {
    pre: {
      title: '🌤️ ASR',
      body: 'Before the day gets away from you... 🌅\nTurn back to Allah with Asr.',
    },
    time: {
      title: '🌤️ ASR',
      body: 'A few minutes for Allah. ☝🏻\nMake time for Asr.',
    },
  },
  maghrib: {
    pre: {
      title: '🌅 MAGHRIB',
      body: 'As the day closes, remember Who gave it to you. 🌟\nMaghrib is almost here.',
    },
    time: {
      title: '🌅 MAGHRIB',
      body: "The sun has set. 🌙\nIt's time for Maghrib.",
    },
  },
  isha: {
    pre: {
      title: '🌙 ISHA',
      body: 'You made it through today. Say Alhamdulillah. ☝🏻\nNow get ready for Isha.',
    },
    time: {
      title: '🌙 ISHA',
      body: 'Put the day down for a moment. 🤍\nIsha time is here.',
    },
  },
} as const;

const afterPrayerCopy = {
  title: 'Mark as done / Streak',
  body: 'Another salah, another step. 🌟\nMark it done. Keep your streak going.',
};

const tahajjudCopy = {
  title: '🌙 Tahajjud: Set your Alarm',
  body: 'Got something on your heart? ❤️‍🩹\nTake it to Allah in Tahajjud.',
};

const notificationCopyFor = (
  prayer: PrayerNotificationTime,
  kind: NotificationKind,
) => {
  const key = prayer.key.toLowerCase() as keyof typeof prayerCopy;
  if (kind === 'after') return afterPrayerCopy;
  return prayerCopy[key]?.[kind] ?? {
    title: kind === 'pre' ? `${prayer.label} in ${PRE_PRAYER_MINUTES} minutes` : `${prayer.label} time`,
    body: kind === 'pre'
      ? `It's almost time for ${prayer.label} prayer.`
      : `It's time for ${prayer.label} prayer.`,
  };
};

export const createPrayerNotificationPreviews = (
  prayers: PrayerNotificationTime[],
  now: Date,
  limit = 6,
) =>
  prayers
    .flatMap((prayer) => {
      const reminder = subtractMinutes(prayer.h, prayer.m, PRE_PRAYER_MINUTES);
      const reminderAt = nextDateForTime(reminder.h, reminder.m, now);
      const prayerAt = nextDateForTime(prayer.h, prayer.m, now);
      const afterTime = shiftMinutes(prayer.h, prayer.m, AFTER_PRAYER_MINUTES);
      const after = nextDateForTime(afterTime.h, afterTime.m, now);
      const preCopy = notificationCopyFor(prayer, 'pre');
      const timeCopy = notificationCopyFor(prayer, 'time');

      return [
        {
          id: `${prayer.key}-reminder`,
          title: preCopy.title,
          body: preCopy.body,
          timeLabel: formatPreviewTime(reminderAt, now),
          at: reminderAt,
        },
        {
          id: `${prayer.key}-time`,
          title: timeCopy.title,
          body: timeCopy.body,
          timeLabel: formatPreviewTime(prayerAt, now),
          at: prayerAt,
        },
        {
          id: `${prayer.key}-after`,
          title: afterPrayerCopy.title,
          body: afterPrayerCopy.body,
          timeLabel: formatPreviewTime(after, now),
          at: after,
        },
      ];
    })
    .concat((() => {
      const fajr = prayers.find((prayer) => prayer.key.toLowerCase() === 'fajr');
      if (!fajr) return [];
      const tahajjud = subtractMinutes(fajr.h, fajr.m, TAHAJJUD_BEFORE_FAJR_MINUTES);
      const tahajjudAt = nextDateForTime(tahajjud.h, tahajjud.m, now);
      return [{
        id: 'tahajjud-alarm',
        title: tahajjudCopy.title,
        body: tahajjudCopy.body,
        timeLabel: formatPreviewTime(tahajjudAt, now),
        at: tahajjudAt,
      }];
    })())
    .sort((a, b) => a.at.getTime() - b.at.getTime())
    .slice(0, limit);

export const schedulePrayerNotifications = (
  prayers: PrayerNotificationTime[],
  location?: { latitude: number; longitude: number; country?: string },
 ) => serializePrayerSchedule(() => schedulePrayerNotificationsNow(prayers, location));

const schedulePrayerNotificationsNow = async (
  prayers: PrayerNotificationTime[],
  location?: { latitude: number; longitude: number; country?: string },
) => {
  if (!Capacitor.isNativePlatform()) return false;

  const cancelExistingPrayerNotifications = async (preserveIds: Set<number> = new Set()) => {
    const pending = await LocalNotifications.getPending();
    const managedIds = new Set([...readManagedPrayerIds(), ...LEGACY_PRAYER_IDS.map(({ id }) => id)]);
    for (const notification of pending.notifications) {
      if ((notification.extra as { source?: string } | undefined)?.source === 'barakah-prayer-times') {
        managedIds.add(notification.id);
      }
    }
    await LocalNotifications.cancel({ notifications: [...managedIds]
      .filter((id) => !preserveIds.has(id))
      .map((id) => ({ id })) });
    try { localStorage.removeItem(MANAGED_PRAYER_IDS_KEY); } catch { /* Storage may be unavailable. */ }
  };
  let displayPermission = await LocalNotifications.checkPermissions();
  // Keep the existing first-run opt-in prompt, but don't repeat it after a
  // dismissal. A user can grant access later in system settings and resume.
  let wasPrompted = false;
  try { wasPrompted = localStorage.getItem(PERMISSION_PROMPTED_KEY) === 'true'; } catch { /* Storage may be unavailable. */ }
  if (displayPermission.display === 'prompt' && !wasPrompted) {
    try { localStorage.setItem(PERMISSION_PROMPTED_KEY, 'true'); } catch { /* Storage may be unavailable. */ }
    displayPermission = await LocalNotifications.requestPermissions();
  }
  if (displayPermission.display !== 'granted') {
    await cancelExistingPrayerNotifications();
    return false;
  }
  // Remove the old indefinite repeats even if a future date lookup temporarily fails.
  await LocalNotifications.cancel({ notifications: LEGACY_PRAYER_IDS });

  if (Capacitor.getPlatform() === 'android') {
    const exactAlarm = await LocalNotifications.checkExactNotificationSetting().catch(() => ({ value: false }));
    if (!exactAlarm.value) {
      console.info('[PrayerNotifications] Android exact-alarm access is unavailable; the OS may deliver alarms inexactly.');
    }
    await LocalNotifications.createChannel({
      id: CHANNEL_ID,
      name: 'Prayer Times',
      description: 'Prayer time reminders and alerts',
      importance: 4,
      visibility: 1,
      vibration: true,
    });
  }

  if (!location) return false;
  const now = new Date();
  let today = await fetchNotificationPrayerDay(location.latitude, location.longitude, now, location.country);
  let dayParts = zonedParts(now, today.timeZone);
  if (dayParts.year !== now.getFullYear() || dayParts.month !== now.getMonth() + 1 || dayParts.day !== now.getDate()) {
    today = await fetchNotificationPrayerDay(location.latitude, location.longitude, dateAtLocalNoon(dayParts), location.country);
    dayParts = zonedParts(now, today.timeZone);
  }
  try { localStorage.setItem(PRAYER_NOTIFICATION_TIMEZONE_KEY, today.timeZone); } catch { /* Storage may be unavailable. */ }
  const pendingBeforeSchedule = await LocalNotifications.getPending();
  const pendingPrayerIds = new Set([
    ...readManagedPrayerIds(),
    ...LEGACY_PRAYER_IDS.map(({ id }) => id),
    ...pendingBeforeSchedule.notifications
      .filter((notification) => (notification.extra as { source?: string } | undefined)?.source === 'barakah-prayer-times')
      .map(({ id }) => id),
  ]);
  const unrelatedNotificationIds = new Set(
    pendingBeforeSchedule.notifications
      .filter(({ id }) => !pendingPrayerIds.has(id))
      .map(({ id }) => id),
  );
  const notifications: LocalNotificationSchema[] = [];
  const assignedIds = new Set<number>();
  const allocateId = (date: string, prayer: string, kind: string) => {
    let id = datedId(date, prayer, kind);
    while (assignedIds.has(id) || unrelatedNotificationIds.has(id)) id = id >= 2_000_009_999 ? 10_000 : id + 1;
    assignedIds.add(id);
    return id;
  };
  for (let dayOffset = 0; dayOffset < SCHEDULING_DAYS; dayOffset += 1) {
    const date = addCalendarDays(dayParts, dayOffset);
    const day = dayOffset === 0
      ? today
      : await fetchNotificationPrayerDay(location.latitude, location.longitude, dateAtLocalNoon(date), location.country);
    const dateKey = `${date.year}-${String(date.month).padStart(2, '0')}-${String(date.day).padStart(2, '0')}`;
    const datedPrayers = day.prayers.filter((prayer) => prayer.key !== 'sunrise');
    for (const prayer of datedPrayers) {
      const base = { ...prayer, dateKey };
      const slots: Array<{ kind: NotificationKind; minutes: number }> = [
        { kind: 'pre', minutes: -PRE_PRAYER_MINUTES },
        { kind: 'time', minutes: 0 },
        { kind: 'after', minutes: AFTER_PRAYER_MINUTES },
      ];
      for (const { kind, minutes } of slots) {
        const total = prayer.h * 60 + prayer.m + minutes;
        const eventDate = total < 0 ? previousCalendarDay(date) : addCalendarDays(date, Math.floor(total / 1440));
        const normalizedTotal = ((total % 1440) + 1440) % 1440;
        const eventHour = Math.floor(normalizedTotal / 60);
        const eventMinute = normalizedTotal % 60;
        const at = zonedDate(eventDate, eventHour, eventMinute, day.timeZone);
        if (at <= now) continue;
        const copy = notificationCopyFor(prayer, kind);
        notifications.push({
          id: allocateId(dateKey, prayer.key, kind), title: copy.title, body: copy.body,
          channelId: CHANNEL_ID, group: NOTIFICATION_GROUP, autoCancel: true,
          schedule: { at, allowWhileIdle: kind === 'time' },
          extra: { ...notificationExtraFor(base, kind, eventHour, eventMinute, at), prayerDate: dateKey, timeZone: day.timeZone },
        });
      }
      if (prayer.key.toLowerCase() === 'fajr') {
        const total = prayer.h * 60 + prayer.m - TAHAJJUD_BEFORE_FAJR_MINUTES;
        let tahajjudDate = date;
        let minuteOfDay = total;
        if (total < 0) { tahajjudDate = previousCalendarDay(date); minuteOfDay += 1440; }
        const at = zonedDate(tahajjudDate, Math.floor(minuteOfDay / 60), minuteOfDay % 60, day.timeZone);
        if (at > now) notifications.push({
          id: allocateId(dateKey, 'tahajjud', 'time'), title: tahajjudCopy.title, body: tahajjudCopy.body,
          channelId: CHANNEL_ID, group: NOTIFICATION_GROUP, autoCancel: true,
          schedule: { at, allowWhileIdle: true },
          extra: { ...notificationExtraFor({ key: 'tahajjud', label: 'Tahajjud' }, 'tahajjud', Math.floor(minuteOfDay / 60), minuteOfDay % 60, at), prayerDate: dateKey, timeZone: day.timeZone },
        });
      }
    }
  }
  notifications.sort((a, b) => a.schedule!.at!.getTime() - b.schedule!.at!.getTime());
  const unrelatedPendingCount = unrelatedNotificationIds.size;
  const platformCapacity = Capacitor.getPlatform() === 'ios'
    ? Math.max(0, MAX_PENDING_PRAYER_NOTIFICATIONS - unrelatedPendingCount)
    : MAX_PENDING_PRAYER_NOTIFICATIONS;
  const upcoming = notifications.slice(0, platformCapacity);
  if (upcoming.length) await LocalNotifications.schedule({ notifications: upcoming });
  // Replace stale requests only after the new set was accepted by the native plugin.
  await cancelExistingPrayerNotifications(new Set(upcoming.map(({ id }) => id)));
  try {
    localStorage.setItem(MANAGED_PRAYER_IDS_KEY, JSON.stringify(upcoming.map(({ id }) => id)));
  } catch { /* Native pending requests remain valid if storage is unavailable. */ }
  return true;
};

const zdtFormat = (date: Date, timeZone: string) => new Intl.DateTimeFormat('en-US', {
  timeZone, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23',
}).formatToParts(date).reduce<Record<string, number>>((parts, part) => {
  if (part.type !== 'literal') parts[part.type] = Number(part.value);
  return parts;
}, {});
type CalendarDate = { year: number; month: number; day: number };
const zonedParts = (date: Date, zone: string): CalendarDate => {
  const parts = zdtFormat(date, zone);
  return { year: parts.year, month: parts.month, day: parts.day };
};
const dateAtLocalNoon = ({ year, month, day }: CalendarDate) => new Date(year, month - 1, day, 12);
const addCalendarDays = (date: CalendarDate, days: number): CalendarDate => zonedParts(new Date(Date.UTC(date.year, date.month - 1, date.day + days, 12)), 'UTC');
const previousCalendarDay = (date: CalendarDate) => addCalendarDays(date, -1);
const zonedDate = (date: CalendarDate, hour: number, minute: number, zone: string) => {
  const target = Date.UTC(date.year, date.month - 1, date.day, hour, minute);
  let guess = target;
  for (let i = 0; i < 3; i += 1) {
    const p = zdtFormat(new Date(guess), zone);
    guess += target - Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  }
  return new Date(guess);
};
const datedId = (date: string, prayer: string, kind: string) => {
  const input = `${date}:${prayer}:${kind}`;
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) hash = Math.imul(hash ^ input.charCodeAt(i), 16777619);
  return (hash >>> 0) % 2_000_000_000 + 10_000;
};

export const cancelPrayerNotifications = () => serializePrayerSchedule(async () => {
  if (!Capacitor.isNativePlatform()) return false;

  await LocalNotifications.cancel({
    notifications: [...new Set([...LEGACY_PRAYER_IDS.map(({ id }) => id), ...readManagedPrayerIds(), ...(await LocalNotifications.getPending()).notifications
      .filter((n) => (n.extra as { source?: string } | undefined)?.source === 'barakah-prayer-times')
      .map(({ id }) => id)])].map((id) => ({ id })),
  });
  try { localStorage.removeItem(MANAGED_PRAYER_IDS_KEY); } catch { /* Storage may be unavailable. */ }

  return true;
});
