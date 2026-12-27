import { createGuardrails, generateSecret, generateSync, generateURI, verifySync } from "otplib";

/**
 * TOTP helpers over otplib 13. Secrets made by otplib 12 are 10 bytes, below the 16 bytes 13 insists on by default,
 * so the minimum is lowered to keep every enrolled account's authenticator working. New secrets are 20 bytes.
 */
const guardrails = createGuardrails({ MIN_SECRET_BYTES: 10 });

export function newTotpSecret(): string {
  return generateSecret();
}

export function totpUri(email: string, issuer: string, secret: string): string {
  return generateURI({ issuer, label: email, secret });
}

/**
 * The time step a code matches, or null. The code before the current one counts too (RFC 6238 5.2): one that ran out while it was
 * being typed used to fail and count toward the lockout. A code is still accepted once (`AuthService.verifyTotpCode`).
 */
export function totpMatchStep(code: string, secret: string): number | null {
  const result = verifySync({ secret, token: code, epochTolerance: [30, 0], guardrails });
  return result.valid && "timeStep" in result ? result.timeStep : null;
}

export function totpNow(secret: string): string {
  return generateSync({ secret, guardrails });
}
