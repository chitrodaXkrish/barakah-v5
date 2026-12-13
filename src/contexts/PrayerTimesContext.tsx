import { createContext, ReactNode, useContext, useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { App as CapacitorApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { useGlobalLocation } from '@/contexts/LocationContext';
import {
  type AppPrayerTime,
  fetchIslamicPrayerTimes,
} from '@/lib/islamicPrayerTimes';
import {
  cancelPrayerNotifications,
  PRAYER_NOTIFICATION_TIMEZONE_KEY,
  schedulePrayerNotifications,
} from '@/lib/prayerNotifications';

interface PrayerTimesContextType {
  prayers: AppPrayerTime[];
  loading: boolean;
  error: string | null;
}

const PrayerTimesContext = createContext<PrayerTimesContextType | undefined>(
  undefined,
);

export const PrayerTimesProvider = ({ children }: { children: ReactNode }) => {
  const { location } = useGlobalLocation();
  const latitude = location?.latitude;
  const longitude = location?.longitude;
  const todayKey = new Date().toLocaleDateString('en-CA');
  const [notificationsEnabled, setNotificationsEnabled] = useState(
    () => localStorage.getItem('barakah_notifications_enabled') !== 'false',
  );

  const query = useQuery({
    queryKey: ['islamic-api-prayer-times', latitude, longitude, location?.country, todayKey],
    enabled: typeof latitude === 'number' && typeof longitude === 'number',
    queryFn: () => fetchIslamicPrayerTimes(latitude!, longitude!, new Date(), location?.country),
    staleTime: 60 * 60 * 1000,
    gcTime: 6 * 60 * 60 * 1000,
  });

  const error =
    query.error instanceof Error
      ? query.error.message
      : query.error
        ? 'Unable to fetch prayer times'
        : null;
  const prayers = query.data ?? [];
  const notificationPrayers = useMemo(() => prayers.filter((prayer) => prayer.key !== 'sunrise'), [prayers]);

  useEffect(() => {
    const syncNotificationSetting = () => {
      setNotificationsEnabled(localStorage.getItem('barakah_notifications_enabled') !== 'false');
    };

    window.addEventListener('barakah-notification-setting-changed', syncNotificationSetting);
    window.addEventListener('storage', syncNotificationSetting);

    return () => {
      window.removeEventListener('barakah-notification-setting-changed', syncNotificationSetting);
      window.removeEventListener('storage', syncNotificationSetting);
    };
  }, []);

  useEffect(() => {
    if (!notificationsEnabled) {
      cancelPrayerNotifications().catch(() => {});
      return;
    }

    if (notificationPrayers.length === 0 || !location) {
      // Also clears legacy repeating IDs during startup before location/API data is ready.
      schedulePrayerNotifications(notificationPrayers, location ? {
        latitude: location.latitude,
        longitude: location.longitude,
        country: location.country,
      } : undefined).catch(() => {});
      return;
    }
    const sync = () => schedulePrayerNotifications(notificationPrayers, {
      latitude: location.latitude,
      longitude: location.longitude,
      country: location.country,
    }).catch((error) => console.warn('[PrayerNotifications] Sync failed:', error));
    sync();

    // Native notifications remain OS-owned while the app is closed. This
    // lightweight timer only replenishes the rolling window while running.
    const locationDate = () => {
      let timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      try { timeZone = localStorage.getItem(PRAYER_NOTIFICATION_TIMEZONE_KEY) || timeZone; } catch { /* Use device timezone. */ }
      return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    };
    let calendarDate = locationDate();
    const dateTimer = window.setInterval(() => {
      const nextDate = locationDate();
      if (nextDate !== calendarDate) {
        calendarDate = nextDate;
        sync();
      }
    }, 60 * 1000);
    let timezoneSignature = `${Intl.DateTimeFormat().resolvedOptions().timeZone}:${new Date().getTimezoneOffset()}`;
    const timezoneTimer = window.setInterval(() => {
      const nextSignature = `${Intl.DateTimeFormat().resolvedOptions().timeZone}:${new Date().getTimezoneOffset()}`;
      if (nextSignature !== timezoneSignature) {
        timezoneSignature = nextSignature;
        sync();
      }
    }, 30 * 60 * 1000);
    const appStateListener = Capacitor.isNativePlatform()
      ? CapacitorApp.addListener('appStateChange', ({ isActive }) => { if (isActive) sync(); })
      : null;
    const resume = () => {
      if (document.visibilityState === 'visible') sync();
    };
    window.addEventListener('focus', resume);
    document.addEventListener('visibilitychange', resume);
    return () => {
      window.clearInterval(dateTimer);
      window.clearInterval(timezoneTimer);
      window.removeEventListener('focus', resume);
      document.removeEventListener('visibilitychange', resume);
      appStateListener?.then((listener) => listener.remove());
    };
  }, [notificationsEnabled, notificationPrayers, location]);

  return (
    <PrayerTimesContext.Provider
      value={{
        prayers,
        loading: query.isLoading || query.isFetching,
        error,
      }}
    >
      {children}
    </PrayerTimesContext.Provider>
  );
};

export const usePrayerTimes = () => {
  const context = useContext(PrayerTimesContext);

  if (!context) {
    throw new Error('usePrayerTimes must be used within a PrayerTimesProvider');
  }

  return context;
};
