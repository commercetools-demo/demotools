'use client';

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  TRACE_COOKIE,
  TRACE_COOKIE_MAX_AGE_S,
  TRACE_LIMIT,
  tracePollDelay,
  type CtApiCall,
} from './model.js';

/**
 * Browser state for the commercetools API panel: whether this browser is
 * recording (the `ct-api-trace` cookie), whether the panel is open and how wide,
 * and the calls polled from `/api/ct-trace`.
 *
 * Recording and the open panel are separate on purpose: closing the panel keeps
 * recording, and reopening shows what happened meanwhile — the way a network log
 * is read after the click, not before. One press of Record lasts 30 minutes.
 */

const OPEN_KEY = 'ct-api-panel-open';
const WIDTH_KEY = 'ct-api-panel-width';
export const MIN_WIDTH = 360;
export const DEFAULT_WIDTH = 560;

// One tiny external store over the cookie and localStorage, so every reader
// re-renders on a change and the server render reads "off".
const listeners = new Set<() => void>();
function subscribe(cb: () => void) {
  listeners.add(cb);
  window.addEventListener('storage', cb);
  return () => {
    listeners.delete(cb);
    window.removeEventListener('storage', cb);
  };
}
function emit() {
  listeners.forEach((cb) => cb());
}

function readCookie(): string | null {
  const hit = document.cookie.split('; ').find((c) => c.startsWith(`${TRACE_COOKIE}=`));
  return hit ? decodeURIComponent(hit.slice(TRACE_COOKIE.length + 1)) : null;
}

function writeCookie(value: string | null) {
  const secure = location.protocol === 'https:' ? '; Secure' : '';
  document.cookie = value
    ? `${TRACE_COOKIE}=${value}; Path=/; Max-Age=${TRACE_COOKIE_MAX_AGE_S}; SameSite=Lax${secure}`
    : `${TRACE_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax${secure}`;
  emit();
}

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // private mode — the panel still works for this page
  }
  emit();
}

const serverNull = () => null;

export function useCtApiTrace(endpoint = '/api/ct-trace') {
  const traceId = useSyncExternalStore(subscribe, readCookie, serverNull);
  const openRaw = useSyncExternalStore(subscribe, () => readStorage(OPEN_KEY), serverNull);
  const widthRaw = useSyncExternalStore(subscribe, () => readStorage(WIDTH_KEY), serverNull);
  const open = openRaw === '1';
  const width = Math.max(MIN_WIDTH, Number(widthRaw) || DEFAULT_WIDTH);
  const recording = !!traceId;

  const [calls, setCalls] = useState<CtApiCall[]>([]);
  const [error, setError] = useState<string | null>(null);
  const lastId = useRef<string | undefined>(undefined);
  const inFlight = useRef(false);

  const failures = useRef(0);

  const poll = useCallback(async () => {
    if (inFlight.current || document.visibilityState === 'hidden') return;
    // The cookie expires on its own; nothing announces it, so look before asking.
    if (!readCookie()) {
      emit();
      return;
    }
    inFlight.current = true;
    try {
      const qs = lastId.current ? `?after=${encodeURIComponent(lastId.current)}` : '';
      const res = await fetch(`${endpoint}${qs}`, { cache: 'no-store' });
      if (!res.ok) {
        failures.current += 1;
        setError(
          res.status === 401
            ? 'Pass the demo gate to record calls.'
            : `Feed answered ${res.status}.`
        );
        return;
      }
      const { calls: fresh } = (await res.json()) as { calls: CtApiCall[] };
      failures.current = 0;
      setError(null);
      if (!fresh.length) return;
      lastId.current = fresh[fresh.length - 1].id;
      setCalls((prev) => {
        const seen = new Set(prev.map((c) => c.id));
        return [...prev, ...fresh.filter((c) => !seen.has(c.id))]
          .sort((a, b) => (a.id < b.id ? -1 : 1))
          .slice(-TRACE_LIMIT);
      });
    } catch {
      // Offline, or the tab is navigating away. The next poll waits longer.
      failures.current += 1;
    } finally {
      inFlight.current = false;
    }
  }, [endpoint]);

  // The open panel polls on a timer that backs off while the feed fails. The
  // closed panel polls only when the page loads, comes back into view or comes
  // back online; opening it catches up on everything recorded meanwhile.
  useEffect(() => {
    if (!recording) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancelled = false;
    const tick = async () => {
      await poll();
      if (cancelled || !open) return;
      clearTimeout(timer);
      timer = setTimeout(tick, tracePollDelay(failures.current));
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') void tick();
    };
    const onOnline = () => {
      failures.current = 0;
      void tick();
    };
    timer = setTimeout(tick, 0);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onOnline);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onOnline);
    };
  }, [recording, open, poll]);

  const start = useCallback(() => {
    lastId.current = undefined;
    writeCookie(crypto.randomUUID());
  }, []);

  const stop = useCallback(() => writeCookie(null), []);

  const clear = useCallback(async () => {
    // The cursor stays where it is, so a call still in flight shows up after.
    setCalls([]);
    await fetch(endpoint, { method: 'DELETE' }).catch(() => undefined);
  }, [endpoint]);

  const setOpen = useCallback((next: boolean) => writeStorage(OPEN_KEY, next ? '1' : '0'), []);
  const setWidth = useCallback(
    (px: number) => writeStorage(WIDTH_KEY, String(Math.round(Math.max(MIN_WIDTH, px)))),
    []
  );

  return { recording, open, width, calls, error, start, stop, clear, setOpen, setWidth };
}
