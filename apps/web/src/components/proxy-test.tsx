"use client";

import { useState } from "react";
import { PROXY_TEST_FORGED_ADDRESS, judgeProxyTest, type ProxyTestReading, type ProxyTestVerdict } from "@lampstand/shared";

const TONE: Record<ProxyTestVerdict["result"], { label: string; box: string }> = {
  ok: {
    label: "Passed",
    box: "border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-700 dark:bg-emerald-950 dark:text-emerald-300",
  },
  warn: {
    label: "Check this",
    box: "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200",
  },
  fail: {
    label: "Failed",
    box: "border-rose-300 bg-rose-50 text-rose-800 dark:border-rose-700 dark:bg-rose-950 dark:text-rose-300",
  },
};

async function ask(body: string, forged: boolean): Promise<ProxyTestReading> {
  const r = await fetch("/api/settings/test/proxies", {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json", ...(forged ? { "x-forwarded-for": PROXY_TEST_FORGED_ADDRESS } : {}) },
    body,
  });
  const parsed = (await r.json().catch(() => null)) as (ProxyTestReading & { message?: unknown }) | null;
  if (!r.ok || !parsed) throw new Error(typeof parsed?.message === "string" ? parsed.message : `Request failed (HTTP ${r.status})`);
  return parsed;
}

/**
 * Tries the proxy settings in the form, saved or not, on this browser's own requests (packages/shared/src/proxy-test.ts).
 * A result is about the values it was run with, so the parent gives a `key` made of both: editing either starts afresh.
 */
export function ProxyTest({ trustedProxies, strict }: { trustedProxies: string; strict: boolean }) {
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ reading: ProxyTestReading; verdict: ProxyTestVerdict } | null>(null);

  async function test() {
    setTesting(true);
    setError(null);
    setDone(null);
    const body = JSON.stringify({ trustedProxies, strict });
    try {
      // In this order: the ordinary request is the one that refreshes this session's recorded address.
      const plain = await ask(body, false);
      const forged = plain.problem ? null : await ask(body, true).catch(() => null);
      setDone({ reading: plain, verdict: judgeProxyTest(plain, forged) });
    } catch (err) {
      setError((err as Error).message || String(err));
    } finally {
      setTesting(false);
    }
  }

  return (
    <div className="mt-3 space-y-2">
      <button
        type="button"
        onClick={() => void test()}
        disabled={testing}
        className="rounded-md border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-60 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
      >
        {testing ? "Testing…" : "Test proxy settings"}
      </button>
      <p className="text-xs text-slate-500 dark:text-slate-400">
        Tries the trusted proxies and strict mode chosen above on your own connection, before you save. Nothing is changed.
      </p>
      <div role="status">
        {error ? <p className={`rounded-md border px-3 py-2 text-sm ${TONE.fail.box}`}>The test could not run: {error}</p> : null}
        {done ? (
          <div className={`space-y-2 rounded-md border px-3 py-2 text-sm ${TONE[done.verdict.result].box}`}>
            <p className="font-medium">
              {TONE[done.verdict.result].label}: {done.verdict.title}
            </p>
            <p>{done.verdict.detail}</p>
            {done.reading.fromEnv ? <p>The list above is blank, so this used TRUSTED_PROXIES from the .env file, read strictly.</p> : null}
            {done.reading.chain.length > 0 ? (
              <div>
                <p>Your request came through:</p>
                <ol className="mt-1 list-decimal space-y-0.5 pl-5">
                  {done.reading.chain.map((h, i, all) => (
                    <li key={i} className="break-all">
                      <span className="font-mono">{h.address}</span>
                      {h.trusted ? ", trusted proxy" : h.address === done.reading.address ? ", the address recorded for you" : ", not in the list"}
                      {i === all.length - 1 ? ", connected to this site" : ""}
                    </li>
                  ))}
                </ol>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
