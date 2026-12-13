import { Readable } from "node:stream";
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateBucketCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
  type CompletedPart,
  type S3ClientConfig,
} from "@aws-sdk/client-s3";
import { resolveS3Config, type S3Config } from "./s3.config";

/** One listed object, in the shape the callers already used. */
export interface S3ListedObject {
  name: string;
  size: number;
  lastModified?: Date;
}

/**
 * A body of unknown length is sent in parts of this size (S3's floor is 5 MiB for every part but the last). One part is held
 * in memory per upload; a backup archive of 10 GB is about 640 parts, far under the 10,000-part ceiling.
 */
export const S3_PART_BYTES = 16 * 1024 * 1024;

/**
 * The object-store calls the app makes, over the AWS SDK. It keeps the method names and arguments of the `minio` client it
 * replaced (2026-12-13: that client's dependencies carried five advisories), so the callers did not change. Errors keep the
 * store's code in `code` (`NoSuchKey`, `NotFound`, `NoSuchBucket`), which the callers test for a definite "not there".
 */
export class S3Store {
  constructor(readonly sdk: S3Client) {}

  async bucketExists(bucket: string): Promise<boolean> {
    try {
      await this.sdk.send(new HeadBucketCommand({ Bucket: bucket }));
      return true;
    } catch (err) {
      const e = withCode(err);
      if (e.code === "NotFound" || e.code === "NoSuchBucket" || httpStatus(err) === 404) return false;
      throw e;
    }
  }

  async makeBucket(bucket: string): Promise<void> {
    await call(() => this.sdk.send(new CreateBucketCommand({ Bucket: bucket })));
  }

  async statObject(bucket: string, key: string): Promise<{ size: number; lastModified?: Date; contentType?: string }> {
    const r = await call(() => this.sdk.send(new HeadObjectCommand({ Bucket: bucket, Key: key })));
    return { size: r.ContentLength ?? 0, lastModified: r.LastModified, contentType: r.ContentType };
  }

  async getObject(bucket: string, key: string): Promise<Readable> {
    const r = await call(() => this.sdk.send(new GetObjectCommand({ Bucket: bucket, Key: key })));
    return bodyStream(r.Body);
  }

  /** `length` bytes from `offset` (an HTTP Range request). */
  async getPartialObject(bucket: string, key: string, offset: number, length: number): Promise<Readable> {
    const r = await call(() =>
      this.sdk.send(new GetObjectCommand({ Bucket: bucket, Key: key, Range: `bytes=${offset}-${offset + length - 1}` })),
    );
    return bodyStream(r.Body);
  }

  /**
   * A Buffer, or a stream with its size, goes in one PUT. A stream without a size (a backup archive being written) goes in
   * parts once it passes one part, and the half-made upload is aborted if anything fails.
   */
  async putObject(
    bucket: string,
    key: string,
    body: Readable | Buffer,
    size?: number,
    meta: { "Content-Type"?: string } = {},
  ): Promise<void> {
    const ContentType = meta["Content-Type"];
    if (Buffer.isBuffer(body)) {
      await call(() => this.sdk.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentLength: body.length, ContentType })));
      return;
    }
    if (size !== undefined) {
      await call(() => this.sdk.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentLength: size, ContentType })));
      return;
    }
    await this.putUnsized(bucket, key, body, ContentType);
  }

  private async putUnsized(bucket: string, key: string, body: Readable, ContentType: string | undefined): Promise<void> {
    const parts = partsOf(body, S3_PART_BYTES);
    const first = await parts.next();
    const firstBuf = first.done ? Buffer.alloc(0) : first.value;
    const second = first.done ? first : await parts.next();
    if (second.done) {
      // Smaller than one part: a plain PUT.
      await call(() => this.sdk.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: firstBuf, ContentLength: firstBuf.length, ContentType })));
      return;
    }
    const created = await call(() => this.sdk.send(new CreateMultipartUploadCommand({ Bucket: bucket, Key: key, ContentType })));
    const UploadId = created.UploadId;
    if (!UploadId) throw new Error("The object store did not start a multipart upload.");
    const done: CompletedPart[] = [];
    try {
      const send = async (buf: Buffer) => {
        const PartNumber = done.length + 1;
        const r = await call(() =>
          this.sdk.send(new UploadPartCommand({ Bucket: bucket, Key: key, UploadId, PartNumber, Body: buf, ContentLength: buf.length })),
        );
        done.push({ ETag: r.ETag, PartNumber });
      };
      await send(firstBuf);
      await send(second.value);
      for (let next = await parts.next(); !next.done; next = await parts.next()) await send(next.value);
      await call(() => this.sdk.send(new CompleteMultipartUploadCommand({ Bucket: bucket, Key: key, UploadId, MultipartUpload: { Parts: done } })));
    } catch (err) {
      await this.sdk.send(new AbortMultipartUploadCommand({ Bucket: bucket, Key: key, UploadId })).catch(() => undefined);
      body.destroy();
      throw err;
    }
  }

  async removeObject(bucket: string, key: string): Promise<void> {
    await call(() => this.sdk.send(new DeleteObjectCommand({ Bucket: bucket, Key: key })));
  }

  /** Every object under `prefix`, page by page. `recursive` is always true here (no delimiter); kept for the old signature. */
  async *listObjectsV2(bucket: string, prefix: string, _recursive = true): AsyncGenerator<S3ListedObject> {
    let ContinuationToken: string | undefined;
    do {
      const r = await call(() => this.sdk.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken })));
      for (const o of r.Contents ?? []) {
        if (o.Key) yield { name: o.Key, size: o.Size ?? 0, lastModified: o.LastModified };
      }
      ContinuationToken = r.IsTruncated ? r.NextContinuationToken : undefined;
    } while (ContinuationToken);
  }
}

/** Cut a stream into buffers of exactly `size` bytes (the last may be shorter; an empty stream yields nothing). */
export async function* partsOf(stream: Readable, size: number): AsyncGenerator<Buffer> {
  let held: Buffer[] = [];
  let heldBytes = 0;
  for await (const chunk of stream) {
    let c = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    while (heldBytes + c.length >= size) {
      const take = size - heldBytes;
      held.push(c.subarray(0, take));
      yield Buffer.concat(held);
      held = [];
      heldBytes = 0;
      c = c.subarray(take);
    }
    if (c.length) {
      held.push(c);
      heldBytes += c.length;
    }
  }
  if (heldBytes) yield Buffer.concat(held);
}

function bodyStream(body: unknown): Readable {
  if (body instanceof Readable) return body;
  if (body && typeof (body as { [Symbol.asyncIterator]?: unknown })[Symbol.asyncIterator] === "function") {
    return Readable.from(body as AsyncIterable<Uint8Array>);
  }
  throw new Error("The object store returned no body.");
}

function httpStatus(err: unknown): number | undefined {
  return (err as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
}

/** The SDK names an S3 error in `name`; the callers read `code`, as the old client set it. */
function withCode(err: unknown): Error & { code?: string } {
  const e = (err instanceof Error ? err : new Error(String(err))) as Error & { code?: string };
  if (!e.code && e.name && e.name !== "Error") e.code = e.name;
  if (!e.code && httpStatus(err) === 404) e.code = "NotFound";
  return e;
}

async function call<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    throw withCode(err);
  }
}

let cached: { client: S3Store; bucket: string; config: S3Config } | null = null;

/**
 * Lazy S3 client. We don't connect at import time so the api can boot in
 * environments where the object store isn't reachable yet (e.g. running migrations
 * against a remote DB without the rest of the compose stack). First call wires it up.
 * Settings are described in s3.config.ts.
 */
export function getS3(): { client: S3Store; bucket: string; config: S3Config } {
  if (cached) return cached;
  const config = resolveS3Config();
  const client = makeS3Client(config);
  cached = { client, bucket: config.bucket, config };
  return cached;
}

/** The SDK's settings for a config (exported for the unit test). */
export function s3ClientOptions(config: S3Config): S3ClientConfig {
  const host = config.endPoint.includes(":") ? `[${config.endPoint}]` : config.endPoint;
  const port = config.port ? `:${config.port}` : "";
  return {
    endpoint: `${config.useSSL ? "https" : "http"}://${host}${port}`,
    region: config.region,
    forcePathStyle: config.pathStyle,
    credentials: { accessKeyId: config.accessKey, secretAccessKey: config.secretKey, sessionToken: config.sessionToken },
    // Checksums only where S3 requires them: the default adds trailing checksums in aws-chunked bodies, which
    // S3-compatible stores (older Garage, Backblaze, self-run MinIO) refuse.
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
    maxAttempts: 3,
  };
}

/** A client for any S3-compatible store (the offsite backup bucket uses this with its own settings). */
export function makeS3Client(config: S3Config): S3Store {
  return new S3Store(new S3Client(s3ClientOptions(config)));
}
