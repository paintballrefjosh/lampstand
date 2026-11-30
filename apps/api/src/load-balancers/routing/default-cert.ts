import { generateKeyPairSync, randomBytes, sign } from "node:crypto";

/**
 * The self-signed certificate the HTTPS bind falls back to for names no stored certificate covers (docs/load-balancers.md,
 * 4.1; docs/load-balancers-trial.md, g). Built here from DER, because Node has no certificate builder and the API image
 * carries no openssl. The certificate has no extensions and a ten-year life; its key is an ECDSA P-256 key.
 */

const OID_ECDSA_SHA256 = "1.2.840.10045.4.3.2";
const OID_COMMON_NAME = "2.5.4.3";
const COMMON_NAME = "lampstand-default";

function length(n: number): Buffer {
  if (n < 0x80) return Buffer.from([n]);
  const hex = n.toString(16);
  const bytes = Buffer.from(hex.length % 2 ? `0${hex}` : hex, "hex");
  return Buffer.concat([Buffer.from([0x80 | bytes.length]), bytes]);
}

function tlv(tag: number, content: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), length(content.length), content]);
}

const seq = (...parts: Buffer[]): Buffer => tlv(0x30, Buffer.concat(parts));
const set = (...parts: Buffer[]): Buffer => tlv(0x31, Buffer.concat(parts));

function oid(dotted: string): Buffer {
  const parts = dotted.split(".").map(Number);
  const bytes: number[] = [parts[0]! * 40 + parts[1]!];
  for (const part of parts.slice(2)) {
    const groups: number[] = [part & 0x7f];
    let rest = part >>> 7;
    while (rest > 0) {
      groups.unshift((rest & 0x7f) | 0x80);
      rest >>>= 7;
    }
    bytes.push(...groups);
  }
  return tlv(0x06, Buffer.from(bytes));
}

/** A non-negative INTEGER: a leading zero byte is added when the high bit is set. */
function integer(value: Buffer): Buffer {
  const body = value[0]! & 0x80 ? Buffer.concat([Buffer.from([0]), value]) : value;
  return tlv(0x02, body);
}

function utcTime(date: Date): Buffer {
  const pad = (n: number) => String(n).padStart(2, "0");
  const text =
    `${pad(date.getUTCFullYear() % 100)}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
    `${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`;
  return tlv(0x17, Buffer.from(text, "ascii"));
}

function commonName(name: string): Buffer {
  return seq(set(seq(oid(OID_COMMON_NAME), tlv(0x0c, Buffer.from(name, "utf8")))));
}

function pem(label: string, der: Buffer): string {
  const body = der.toString("base64").match(/.{1,64}/g)!.join("\n");
  return `-----BEGIN ${label}-----\n${body}\n-----END ${label}-----\n`;
}

/** A certificate and its key as one PEM (certificate first, then the key), the form the Data Plane API stores. */
export function generateDefaultCertPem(now: Date = new Date()): string {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const spki = publicKey.export({ type: "spki", format: "der" });
  const signatureAlgorithm = seq(oid(OID_ECDSA_SHA256));
  const serial = randomBytes(16);
  serial[0] = serial[0]! & 0x7f || 1;
  const notBefore = new Date(now.getTime() - 24 * 3_600_000);
  const notAfter = new Date(now.getTime() + 10 * 365 * 24 * 3_600_000);
  const tbs = seq(
    tlv(0xa0, integer(Buffer.from([2]))),
    integer(serial),
    signatureAlgorithm,
    commonName(COMMON_NAME),
    seq(utcTime(notBefore), utcTime(notAfter)),
    commonName(COMMON_NAME),
    Buffer.from(spki),
  );
  const signature = sign("sha256", tbs, privateKey);
  const certificate = seq(tbs, signatureAlgorithm, tlv(0x03, Buffer.concat([Buffer.from([0]), signature])));
  const key = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  return pem("CERTIFICATE", certificate) + key;
}
