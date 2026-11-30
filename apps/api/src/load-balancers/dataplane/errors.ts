/**
 * Errors of the Data Plane API client (docs/load-balancers.md, section 11). Messages are shown to people and written to
 * the database, so they never carry a credential: the node's password and HTTP basic auth values are replaced.
 */

/** Replaces the given secrets, HTTP basic auth values and password hashes in a message. */
export function redactSecrets(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (secret.length > 0) out = out.split(secret).join("[hidden]");
  }
  return out
    .replace(/Basic\s+[A-Za-z0-9+/=]{8,}/g, "Basic [hidden]")
    .replace(/\$[1-9a-z]+\$[^\s]+/gi, "[hidden]");
}

/** The Data Plane API refused a request, or answered with something unexpected. `code` is the API's own error code, if any. */
export class DataplaneError extends Error {
  readonly status: number;
  readonly code: number | null;
  constructor(status: number, code: number | null, message: string) {
    super(message);
    this.name = "DataplaneError";
    this.status = status;
    this.code = code;
  }
}

/**
 * A reload did not succeed. HAProxy keeps running the last good configuration and the file is restored, but the Data Plane
 * API's view is not: the node is marked degraded and resynced before the next change (docs/load-balancers-trial.md, b).
 */
export class ReloadFailedError extends Error {
  readonly reloadId: string;
  readonly response: string;
  constructor(reloadId: string, response: string, message: string) {
    super(message);
    this.name = "ReloadFailedError";
    this.reloadId = reloadId;
    this.response = response;
  }
}
