'use client';

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useCtApiTrace, MIN_WIDTH } from './useCtApiTrace.js';
import { formatSize, resourceLabel, statusTone, type CtApiCall } from './model.js';
import CtApiCallDetail from './CtApiCallDetail.js';

type Kind = 'all' | 'rest' | 'graphql' | 'errors';

const KINDS: Array<[Kind, string]> = [
  ['all', 'All'],
  ['rest', 'REST'],
  ['graphql', 'GraphQL'],
  ['errors', 'Errors'],
];

function matchesKind(call: CtApiCall, kind: Kind) {
  if (kind === 'rest') return call.service !== 'graphql';
  if (kind === 'graphql') return call.service === 'graphql';
  if (kind === 'errors') return statusTone(call.status) !== 'ok';
  return true;
}

function callName(call: CtApiCall) {
  return call.service === 'graphql' && call.operation
    ? `graphql · ${call.operation}`
    : resourceLabel(call.path);
}

/**
 * The commercetools API panel: a collapsible sidebar on the right that lists
 * every call this storefront's server made to commercetools for this browser,
 * the way a browser's Network tab lists the browser's own requests.
 *
 * Closed, it is a tab on the right edge with a running count. Open, it docks
 * beside the page (the page narrows rather than being covered) and can be
 * dragged wider. Desktop widths only — it is a presenter's tool.
 */
export default function CtApiPanel({ endpoint }: { endpoint?: string } = {}) {
  const { recording, open, width, calls, error, start, stop, clear, setOpen, setWidth } =
    useCtApiTrace(endpoint);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [kind, setKind] = useState<Kind>('all');
  const listRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);

  const visible = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    return calls.filter(
      (c) =>
        matchesKind(c, kind) &&
        (!needle ||
          c.path.toLowerCase().includes(needle) ||
          c.operation?.toLowerCase().includes(needle) ||
          c.method.toLowerCase() === needle ||
          String(c.status) === needle)
    );
  }, [calls, filter, kind]);

  const selected = calls.find((c) => c.id === selectedId) ?? null;
  const totals = useMemo(
    () => ({
      size: visible.reduce((n, c) => n + c.responseSize, 0),
      ms: visible.reduce((n, c) => n + c.durationMs, 0),
      errors: calls.filter((c) => statusTone(c.status) !== 'ok').length,
    }),
    [visible, calls]
  );

  // Dock: the page gives up the panel's width instead of sitting under it.
  useEffect(() => {
    if (!open) return;
    const mq = window.matchMedia('(min-width: 768px)');
    const apply = () => {
      document.body.style.paddingRight = mq.matches ? `${width}px` : '';
    };
    apply();
    mq.addEventListener('change', apply);
    return () => {
      mq.removeEventListener('change', apply);
      document.body.style.paddingRight = '';
    };
  }, [open, width]);

  // Follow new calls while the list is scrolled to the bottom, as a log does.
  useLayoutEffect(() => {
    const el = listRef.current;
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight;
  }, [visible.length, open]);

  const onListScroll = () => {
    const el = listRef.current;
    if (el) stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
  };

  const startResize = (e: React.PointerEvent) => {
    e.preventDefault();
    const move = (ev: PointerEvent) =>
      setWidth(Math.min(window.innerWidth * 0.8, window.innerWidth - ev.clientX));
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-expanded={false}
        aria-controls="ct-api-panel"
        className="fixed top-1/2 right-0 z-[60] hidden -translate-y-1/2 flex-col items-center gap-2 rounded-l-md border border-r-0 border-[#cccccc] bg-white px-1.5 py-3 text-[11px] font-semibold tracking-wide text-black shadow-md hover:bg-[#f2f2f2] md:flex"
        title="commercetools API calls"
      >
        <span
          className={`h-2 w-2 rounded-full ${recording ? 'bg-[#cd2215]' : 'bg-[#bbbbbb]'}`}
          aria-hidden
        />
        <span className="[writing-mode:vertical-rl]">CT API</span>
        {calls.length > 0 && (
          <span className="rounded-full bg-[var(--ct-api-accent,#0059a8)] px-1.5 py-0.5 text-[10px] text-white">
            {calls.length}
          </span>
        )}
        <span className="sr-only">
          {recording ? `, recording, ${calls.length} calls` : ', not recording'}
        </span>
      </button>
    );
  }

  return (
    <aside
      id="ct-api-panel"
      aria-label="commercetools API calls"
      style={{ width, minWidth: MIN_WIDTH }}
      className="fixed top-0 right-0 bottom-0 z-[60] hidden flex-col border-l border-[#cccccc] bg-white font-sans text-black shadow-[-4px_0_12px_rgba(0,0,0,0.08)] md:flex"
    >
      <div
        onPointerDown={startResize}
        className="absolute top-0 bottom-0 left-0 w-1.5 -translate-x-1/2 cursor-col-resize hover:bg-[var(--ct-api-accent,#0059a8)]/30"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize panel"
      />

      <header className="flex items-center gap-2 border-b border-[#dddddd] px-3 py-2">
        <button
          type="button"
          onClick={recording ? stop : start}
          aria-pressed={recording}
          title={recording ? 'Stop recording' : 'Record calls'}
          className="flex h-6 w-6 items-center justify-center rounded hover:bg-[#f2f2f2]"
        >
          <span
            className={`h-3 w-3 rounded-full ${recording ? 'bg-[#cd2215]' : 'border-2 border-[#757575]'}`}
          />
          <span className="sr-only">{recording ? 'Stop recording' : 'Record calls'}</span>
        </button>
        <button
          type="button"
          onClick={() => {
            setSelectedId(null);
            void clear();
          }}
          title="Clear"
          className="rounded px-1.5 py-0.5 text-xs text-[#333] hover:bg-[#f2f2f2]"
        >
          Clear
        </button>
        <h2 className="ml-1 text-sm font-semibold">commercetools API</h2>
        <button
          type="button"
          onClick={() => setOpen(false)}
          aria-expanded
          aria-controls="ct-api-panel"
          className="ml-auto rounded px-2 py-0.5 text-lg leading-none text-[#555] hover:bg-[#f2f2f2] hover:text-black"
          aria-label="Collapse panel"
          title="Collapse"
        >
          ›
        </button>
      </header>

      <div className="flex items-center gap-2 border-b border-[#dddddd] bg-[#f7f7f7] px-3 py-1.5">
        <input
          type="search"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="Filter path, operation, status"
          aria-label="Filter calls"
          className="min-w-0 flex-1 rounded border border-[#757575] bg-white px-2 py-0.5 text-xs"
        />
        <div className="flex gap-0.5" role="group" aria-label="Call type">
          {KINDS.map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-pressed={kind === id}
              onClick={() => setKind(id)}
              className={`rounded px-2 py-0.5 text-[11px] ${
                kind === id ? 'bg-[var(--ct-api-accent,#0059a8)] text-white' : 'text-[#333] hover:bg-[#e6e6e6]'
              }`}
            >
              {label}
              {id === 'errors' && totals.errors > 0 ? ` ${totals.errors}` : ''}
            </button>
          ))}
        </div>
      </div>

      <div
        ref={listRef}
        onScroll={onListScroll}
        className={`overflow-auto ${selected ? 'h-[40%] shrink-0' : 'min-h-0 flex-1'}`}
      >
        {!recording && calls.length === 0 ? (
          <EmptyState
            title="Record what this storefront asks commercetools"
            body="Every call the storefront's server makes to commercetools on your behalf — REST, GraphQL and Checkout sessions — appears here as you browse. Reload after starting to capture the page you are on."
            action={{ label: 'Start recording', onClick: start }}
          />
        ) : visible.length === 0 ? (
          <EmptyState
            title={calls.length ? 'No calls match the filter' : 'Waiting for calls'}
            body={
              calls.length
                ? 'Clear the filter to see every call.'
                : 'Browse the store, or reload this page to capture its render.'
            }
            action={
              calls.length ? undefined : { label: 'Reload page', onClick: () => location.reload() }
            }
          />
        ) : (
          <table className="w-full table-fixed border-collapse text-[11px]">
            <thead className="sticky top-0 bg-white text-left text-[#555] shadow-[0_1px_0_#dddddd]">
              <tr>
                <th className="w-14 px-2 py-1 font-medium">Method</th>
                <th className="px-2 py-1 font-medium">Name</th>
                <th className="w-14 px-2 py-1 font-medium">Status</th>
                <th className="w-20 px-2 py-1 text-right font-medium">Time</th>
                <th className="w-20 px-2 py-1 text-right font-medium">Size</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((call) => {
                const tone = statusTone(call.status);
                const isSelected = call.id === selectedId;
                return (
                  <tr
                    key={call.id}
                    onClick={() => setSelectedId(isSelected ? null : call.id)}
                    className={`cursor-pointer border-b border-[#eeeeee] ${
                      isSelected ? 'bg-[#e3eefa]' : 'hover:bg-[#f5f5f5]'
                    } ${tone === 'ok' ? '' : 'text-[#b61e13]'}`}
                  >
                    <td className="px-2 py-1 font-mono">{call.method}</td>
                    <td className="truncate px-2 py-1 font-mono" title={call.url}>
                      <button
                        type="button"
                        className="w-full truncate text-left"
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedId(isSelected ? null : call.id);
                        }}
                        aria-pressed={isSelected}
                      >
                        {callName(call)}
                      </button>
                    </td>
                    <td className="px-2 py-1 font-mono">{call.status || '—'}</td>
                    <td className="px-2 py-1 text-right font-mono whitespace-nowrap">
                      {call.durationMs} ms
                    </td>
                    <td className="px-2 py-1 text-right font-mono whitespace-nowrap">
                      {formatSize(call.responseSize)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {selected && <CtApiCallDetail call={selected} onClose={() => setSelectedId(null)} />}

      <footer className="flex items-center gap-3 border-t border-[#dddddd] bg-[#f7f7f7] px-3 py-1 text-[11px] text-[#555]">
        <span>
          {visible.length} {visible.length === 1 ? 'call' : 'calls'}
        </span>
        <span>{formatSize(totals.size)}</span>
        <span>{totals.ms} ms total</span>
        {error && <span className="ml-auto text-[#b61e13]">{error}</span>}
      </footer>
    </aside>
  );
}

function EmptyState({
  title,
  body,
  action,
}: {
  title: string;
  body: string;
  action?: { label: string; onClick: () => void };
}) {
  return (
    <div className="flex flex-col items-start gap-2 p-5 text-sm">
      <p className="font-semibold">{title}</p>
      <p className="text-xs text-[#555]">{body}</p>
      {action && (
        <button
          type="button"
          onClick={action.onClick}
          className="mt-1 rounded bg-[var(--ct-api-accent,#0059a8)] px-3 py-1.5 text-xs font-semibold text-white hover:brightness-90"
        >
          {action.label}
        </button>
      )}
    </div>
  );
}
