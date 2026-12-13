import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { afterAll, describe, expect, it } from "vitest";
import { S3_PART_BYTES, makeS3Client } from "../src/attachments/s3.client";
import { resolveS3Config } from "../src/attachments/s3.config";

/**
 * The S3 adapter against a real store (Garage, AWS, any S3-compatible). Runs only when S3_TEST_ENDPOINT,
 * S3_TEST_ACCESS_KEY, S3_TEST_SECRET_KEY and S3_TEST_BUCKET are set; S3_TEST_REGION is optional. Everything it
 * writes is under a fresh `s3-adapter-test/<uuid>/` prefix and is removed at the end. The bucket must exist.
 */
const env = process.env;
const ready = Boolean(env.S3_TEST_ENDPOINT && env.S3_TEST_ACCESS_KEY && env.S3_TEST_SECRET_KEY && env.S3_TEST_BUCKET);

describe.skipIf(!ready)("S3Store against a real store", () => {
  const config = ready
    ? resolveS3Config({
        S3_ENDPOINT: env.S3_TEST_ENDPOINT,
        S3_ACCESS_KEY: env.S3_TEST_ACCESS_KEY,
        S3_SECRET_KEY: env.S3_TEST_SECRET_KEY,
        S3_BUCKET: env.S3_TEST_BUCKET,
        S3_REGION: env.S3_TEST_REGION,
      })
    : null;
  const store = config ? makeS3Client(config) : null;
  const bucket = config?.bucket ?? "";
  const prefix = `s3-adapter-test/${randomUUID()}/`;
  const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
  const read = async (s: Readable) => {
    const parts: Buffer[] = [];
    for await (const c of s) parts.push(c as Buffer);
    return Buffer.concat(parts);
  };

  afterAll(async () => {
    if (!store) return;
    for await (const o of store.listObjectsV2(bucket, prefix, true)) await store.removeObject(bucket, o.name);
  });

  it("sees the bucket", async () => {
    expect(await store!.bucketExists(bucket)).toBe(true);
    expect(await store!.bucketExists(`no-such-bucket-${randomUUID().slice(0, 8)}`)).toBe(false);
  });

  it("puts, stats, reads, reads a range and removes a small object", async () => {
    const body = Buffer.from("hello, object store");
    await store!.putObject(bucket, `${prefix}small.txt`, body, body.length, { "Content-Type": "text/plain" });
    expect((await store!.statObject(bucket, `${prefix}small.txt`)).size).toBe(body.length);
    expect((await read(await store!.getObject(bucket, `${prefix}small.txt`))).toString()).toBe("hello, object store");
    expect((await read(await store!.getPartialObject(bucket, `${prefix}small.txt`, 7, 6))).toString()).toBe("object");
    await store!.removeObject(bucket, `${prefix}small.txt`);
    await expect(store!.statObject(bucket, `${prefix}small.txt`)).rejects.toMatchObject({ code: "NotFound" });
    await expect(store!.getObject(bucket, `${prefix}small.txt`)).rejects.toMatchObject({ code: "NoSuchKey" });
  });

  it("puts a sized stream", async () => {
    const body = randomBytes(300_000);
    await store!.putObject(bucket, `${prefix}sized.bin`, Readable.from([body.subarray(0, 100_000), body.subarray(100_000)]), body.length, {});
    expect(sha(await read(await store!.getObject(bucket, `${prefix}sized.bin`)))).toBe(sha(body));
  });

  it("puts a stream of unknown length larger than two parts (multipart) and reads it back whole", async () => {
    const body = randomBytes(S3_PART_BYTES * 2 + 4321);
    const chunks: Buffer[] = [];
    for (let i = 0; i < body.length; i += 1_000_000) chunks.push(body.subarray(i, i + 1_000_000));
    await store!.putObject(bucket, `${prefix}big.gz`, Readable.from(chunks), undefined, { "Content-Type": "application/gzip" });
    expect((await store!.statObject(bucket, `${prefix}big.gz`)).size).toBe(body.length);
    expect(sha(await read(await store!.getObject(bucket, `${prefix}big.gz`)))).toBe(sha(body));
  }, 120_000);

  it("lists what is under the prefix", async () => {
    const names: string[] = [];
    for await (const o of store!.listObjectsV2(bucket, prefix, true)) names.push(o.name.slice(prefix.length));
    expect(names.sort()).toEqual(["big.gz", "sized.bin"]);
  });
});
