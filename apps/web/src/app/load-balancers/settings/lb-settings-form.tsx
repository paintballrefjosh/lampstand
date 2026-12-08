"use client";

import { useState } from "react";
import { lbSettingsInputSchema, parseDnsResolverList, type LbSettings } from "@lampstand/shared";
import { lbCall } from "../_components/routing/lb-client";
import { lbBtnPrimary, lbBtnSecondary, lbError, lbHint, lbInput, lbLabel, lbOk } from "../_components/routing/lb-ui";

const DIRECTORY_LABEL: Record<LbSettings["acmeDirectory"], string> = {
  production: "Let's Encrypt, production",
  staging: "Let's Encrypt, staging (for tests; certificates are not trusted by browsers)",
  custom: "Custom directory address",
};

/**
 * The ACME and Cloudflare fields. The token follows the API's "[saved]" rule: an untouched field keeps the stored token,
 * typing replaces it, and "Clear" removes it on save.
 */
export function LbSettingsForm({ initial }: { initial: LbSettings }) {
  const [current, setCurrent] = useState<LbSettings>(initial);
  const [email, setEmail] = useState(initial.acmeEmail);
  const [directory, setDirectory] = useState<LbSettings["acmeDirectory"]>(initial.acmeDirectory);
  const [customUrl, setCustomUrl] = useState(initial.acmeCustomUrl);
  const [dnsResolvers, setDnsResolvers] = useState(initial.dnsResolvers);
  const [tokenDraft, setTokenDraft] = useState("");
  const [clearToken, setClearToken] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const hasToken = current.cloudflareToken === "[saved]";

  function tokenValue(): string {
    if (clearToken) return "";
    if (tokenDraft !== "") return tokenDraft;
    return hasToken ? "[saved]" : "";
  }

  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (directory === "custom" && !/^https:\/\//i.test(customUrl.trim())) {
      setError("The custom directory address must start with https://");
      return;
    }
    const body = {
      acmeEmail: email.trim(),
      acmeDirectory: directory,
      acmeCustomUrl: directory === "custom" ? customUrl.trim() : "",
      dnsResolvers: dnsResolvers.trim(),
      cloudflareToken: tokenValue(),
    };
    const badServers = parseDnsResolverList(dnsResolvers).bad;
    if (badServers.length) {
      setError(`Not an IP address: ${badServers.join(", ")}`);
      return;
    }
    const parsed = lbSettingsInputSchema.safeParse(body);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Check the settings.");
      return;
    }
    setBusy(true);
    const res = await lbCall<LbSettings>("PUT", "settings", parsed.data);
    setBusy(false);
    if (!res.ok) {
      setError(res.message);
      return;
    }
    setCurrent(res.data);
    setEmail(res.data.acmeEmail);
    setDirectory(res.data.acmeDirectory);
    setCustomUrl(res.data.acmeCustomUrl);
    setDnsResolvers(res.data.dnsResolvers);
    setTokenDraft("");
    setClearToken(false);
    setNotice("Settings saved.");
  }

  return (
    <form onSubmit={save} className="mt-2 space-y-5" noValidate>
      {error ? (
        <p role="alert" className={lbError}>
          {error}
        </p>
      ) : null}
      {notice ? (
        <p role="status" className={lbOk}>
          {notice}
        </p>
      ) : null}

      <div>
        <label htmlFor="lb-acme-email" className={lbLabel}>
          ACME account email
        </label>
        <input
          id="lb-acme-email"
          type="email"
          autoComplete="off"
          className={lbInput}
          value={email}
          aria-describedby="lb-acme-email-hint"
          onChange={(e) => setEmail(e.target.value)}
        />
        <p id="lb-acme-email-hint" className={lbHint}>
          The authority sends expiry warnings here. Optional, but recommended.
        </p>
      </div>

      <div>
        <label htmlFor="lb-acme-directory" className={lbLabel}>
          Certificate authority
        </label>
        <select
          id="lb-acme-directory"
          className={lbInput}
          value={directory}
          aria-describedby="lb-acme-directory-hint"
          onChange={(e) => setDirectory(e.target.value as LbSettings["acmeDirectory"])}
        >
          {(Object.keys(DIRECTORY_LABEL) as LbSettings["acmeDirectory"][]).map((d) => (
            <option key={d} value={d}>
              {DIRECTORY_LABEL[d]}
            </option>
          ))}
        </select>
        <p id="lb-acme-directory-hint" className={lbHint}>
          Use staging while testing. Production has strict rate limits.
        </p>
      </div>

      {directory === "custom" ? (
        <div>
          <label htmlFor="lb-acme-custom" className={lbLabel}>
            Custom directory address
          </label>
          <input
            id="lb-acme-custom"
            type="url"
            className={lbInput}
            value={customUrl}
            placeholder="https://acme.example.org/directory"
            aria-describedby="lb-acme-custom-hint"
            onChange={(e) => setCustomUrl(e.target.value)}
          />
          <p id="lb-acme-custom-hint" className={lbHint}>
            An https address of an ACME directory.
          </p>
        </div>
      ) : null}

      <div>
        <label htmlFor="lb-cf-token" className={lbLabel}>
          Cloudflare API token
        </label>
        <div className="mt-1 flex flex-wrap items-center gap-2">
          <input
            id="lb-cf-token"
            type="password"
            autoComplete="new-password"
            className={`${lbInput} sm:max-w-md`}
            value={tokenDraft}
            disabled={clearToken}
            placeholder={clearToken ? "Will be removed on save" : hasToken ? "Saved. Type to replace it." : ""}
            aria-describedby="lb-cf-token-hint lb-cf-token-state"
            onChange={(e) => setTokenDraft(e.target.value)}
          />
          {hasToken && !clearToken ? (
            <button type="button" className={lbBtnSecondary} onClick={() => setClearToken(true)}>
              Clear the saved token
            </button>
          ) : null}
          {clearToken ? (
            <button type="button" className={lbBtnSecondary} onClick={() => setClearToken(false)}>
              Keep the saved token
            </button>
          ) : null}
        </div>
        <p id="lb-cf-token-state" className={lbHint}>
          {clearToken
            ? "The saved token will be removed when you save."
            : hasToken
              ? "A token is saved. It is never shown again."
              : "No token saved. DNS validation and public DNS records need one."}
        </p>
        <p id="lb-cf-token-hint" className={lbHint}>
          Create it in Cloudflare with Zone Read and DNS Edit, limited to only the zones used for certificates and records.
        </p>
      </div>

      <div>
        <label htmlFor="lb-dns-resolvers" className={lbLabel}>
          DNS servers for certificate checks
        </label>
        <input
          id="lb-dns-resolvers"
          type="text"
          autoComplete="off"
          spellCheck={false}
          className={`${lbInput} sm:max-w-md`}
          value={dnsResolvers}
          placeholder="1.1.1.1, 8.8.8.8, 9.9.9.9"
          aria-describedby="lb-dns-resolvers-hint"
          onChange={(e) => setDnsResolvers(e.target.value)}
        />
        <p id="lb-dns-resolvers-hint" className={lbHint}>
          For DNS validation, Lampstand asks these servers (in order) for the domain&apos;s name servers, then asks those name
          servers for the temporary record. Use public servers if your own DNS is authoritative for the domain. Leave empty to
          use this server&apos;s own resolver. They need to be reachable on port 53 from the API host.
        </p>
      </div>

      <div className="flex justify-end">
        <button type="submit" className={lbBtnPrimary} disabled={busy}>
          {busy ? "Saving..." : "Save settings"}
        </button>
      </div>
    </form>
  );
}
