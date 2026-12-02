'use client';

import { useState } from 'react';
import {
  formatSize,
  graphqlParts,
  prettyBody,
  queryParams,
  toCurl,
  type CtApiCall,
} from './model.js';

type Tab = 'headers' | 'payload' | 'response';

interface Props {
  call: CtApiCall;
  onClose: () => void;
}

/** One recorded call, split into the three views a network inspector has. */
export default function CtApiCallDetail({ call, onClose }: Props) {
  const [tab, setTab] = useState<Tab>('headers');
  const [copied, setCopied] = useState(false);
  const params = queryParams(call.path);
  const gql = call.service === 'graphql' ? graphqlParts(call.requestBody) : null;

  const copyCurl = async () => {
    try {
      await navigator.clipboard.writeText(toCurl(call));
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // clipboard refused; nothing to undo
    }
  };

  const tabs: Array<[Tab, string]> = [
    ['headers', 'Headers'],
    ['payload', 'Payload'],
    ['response', 'Response'],
  ];

  return (
    <section
      className="flex min-h-0 flex-1 flex-col border-t border-[#cccccc]"
      aria-label="Call details"
    >
      <div
        className="flex items-center gap-1 border-b border-[#dddddd] bg-[#f7f7f7] px-2"
        role="tablist"
      >
        <button
          type="button"
          onClick={onClose}
          className="mr-1 rounded px-1.5 py-1 text-[#555] hover:bg-[#e6e6e6] hover:text-black"
          aria-label="Close details"
        >
          ×
        </button>
        {tabs.map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
            className={`border-b-2 px-2.5 py-1.5 text-xs ${
              tab === id
                ? 'border-[var(--ct-api-accent,#0059a8)] font-semibold text-black'
                : 'border-transparent text-[#555] hover:text-black'
            }`}
          >
            {label}
          </button>
        ))}
        <button
          type="button"
          onClick={copyCurl}
          className="ml-auto rounded border border-[#cccccc] bg-white px-2 py-0.5 text-[11px] text-[#333] hover:bg-[#f2f2f2]"
        >
          {copied ? 'Copied' : 'Copy as cURL'}
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-auto p-3 text-xs" role="tabpanel">
        {tab === 'headers' && (
          <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1.5">
            <Row label="Request URL" value={call.url} mono />
            <Row label="Method" value={call.method} />
            <Row label="Status" value={call.status ? String(call.status) : 'No response'} />
            <Row label="Service" value={serviceLabel(call.service)} />
            {call.operation && <Row label="Operation" value={call.operation} mono />}
            <Row label="Started" value={new Date(call.startedAt).toLocaleTimeString()} />
            <Row label="Duration" value={`${call.durationMs} ms`} />
            <Row label="Response size" value={formatSize(call.responseSize)} />
            {call.correlationId && <Row label="Correlation ID" value={call.correlationId} mono />}
            {params.length > 0 && (
              <>
                <dt className="col-span-2 mt-3 font-semibold text-black">Query parameters</dt>
                {params.map(([k, v], i) => (
                  <Row key={`${k}-${i}`} label={k} value={v} mono />
                ))}
              </>
            )}
          </dl>
        )}

        {tab === 'payload' &&
          (gql ? (
            <>
              <h3 className="mb-1 font-semibold">Query</h3>
              <Code text={gql.query} />
              {gql.variables && (
                <>
                  <h3 className="mt-3 mb-1 font-semibold">Variables</h3>
                  <Code text={gql.variables} />
                </>
              )}
            </>
          ) : call.requestBody ? (
            <Code text={prettyBody(call.requestBody)} truncated={call.requestTruncated} />
          ) : (
            <p className="text-[#555]">This request has no body.</p>
          ))}

        {tab === 'response' &&
          (call.responseBody ? (
            <Code text={prettyBody(call.responseBody)} truncated={call.responseTruncated} />
          ) : (
            <p className="text-[#555]">No response body.</p>
          ))}
      </div>
    </section>
  );
}

function serviceLabel(service: CtApiCall['service']) {
  if (service === 'graphql') return 'GraphQL API';
  if (service === 'sessions') return 'Checkout Sessions API';
  return 'HTTP API';
}

function Row({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <>
      <dt className="text-[#555]">{label}</dt>
      <dd className={`break-all text-black ${mono ? 'font-mono' : ''}`}>{value}</dd>
    </>
  );
}

function Code({ text, truncated }: { text: string; truncated?: boolean }) {
  return (
    <>
      {truncated && (
        <p className="mb-2 rounded bg-[#fff8d6] px-2 py-1 text-[11px] text-[#5c4b00]">
          Cut at 100,000 characters.
        </p>
      )}
      <pre className="font-mono text-[11px] leading-relaxed break-all whitespace-pre-wrap text-[#1a1a1a]">
        {text}
      </pre>
    </>
  );
}
