'use client';
import { useEffect, useState } from 'react';
import { formatMalaysiaDateTime } from '@/lib/malaysia-date-time';

export function ForegroundActivityTracker({ enabled }: { enabled: boolean }) {
  useEffect(() => {
    if (!enabled) return;
    let lastAttempt = -Infinity;
    const record = (kind: 'foreground' | 'interaction') => {
      if (document.visibilityState !== 'visible' || performance.now() - lastAttempt < 300000) return;
      lastAttempt = performance.now();
      void fetch('/api/account/activity', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind }), cache: 'no-store' }).catch(() => { lastAttempt = -Infinity; });
    };
    const foreground = () => record('foreground');
    const interaction = (event: Event) => { if (event.isTrusted) record('interaction'); };
    foreground();
    document.addEventListener('visibilitychange', foreground);
    window.addEventListener('focus', foreground);
    document.addEventListener('pointerdown', interaction);
    document.addEventListener('keydown', interaction);
    return () => {
      document.removeEventListener('visibilitychange', foreground);
      window.removeEventListener('focus', foreground);
      document.removeEventListener('pointerdown', interaction);
      document.removeEventListener('keydown', interaction);
    };
  }, [enabled]);
  return null;
}

type Activity = Record<string, string | null>;
const requests = new Map<string, { at: number; promise: Promise<Activity> }>();
function activityFor(accountId: string) {
  const existing = requests.get(accountId);
  if (existing && Date.now() - existing.at < 60000) return existing.promise;
  const promise = fetch('/api/account/activity', { cache: 'no-store', credentials: 'same-origin' }).then(async response => {
    if (!response.ok) throw new Error('Activity unavailable');
    const { activity } = await response.json();
    return Object.fromEntries(activity.map((row: { teacher_id: string; last_access_at: string | null }) => [row.teacher_id, row.last_access_at]));
  });
  requests.set(accountId, { at: Date.now(), promise });
  return promise;
}
export function TeacherLastAccess({ teacherId, accountId }: { teacherId: string; accountId: string }) {
  const [value, setValue] = useState<string>('Loading…');
  useEffect(() => {
    let live = true;
    activityFor(accountId).then(rows => { if (live) setValue(rows[teacherId] ? formatMalaysiaDateTime(rows[teacherId]) : 'Never accessed'); }).catch(() => { if (live) setValue('Unavailable'); });
    return () => { live = false; };
  }, [teacherId, accountId]);
  return <span>{value}</span>;
}
