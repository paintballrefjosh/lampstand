import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import type { S3Client } from "@aws-sdk/client-s3";
import { S3Store, S3_PART_BYTES, partsOf, s3ClientOptions } from "../src/attachments/s3.client";
import { resolveS3Config } from "../src/attachments/s3.config";

/** A stand-in for the SDK client: records each command by its class name and answers from `reply`. */
function fakeSdk(reply: (name: string, input: Record<string, unknown>) => unknown) {
  const calls: Array<{ name: string; input: Record<string, unknown> }> = [];
  const sdk = {
    send: async (cmd: { constructor: { name: string }; input: Record<string, unknown> }) => {
      const name = cmd.constructor.name;
      calls.push({ name, input: cmd.input });
      const r = reply(name, cmd.input);
      if (r instanceof Error) throw r;
      return r ?? {};
    },
  };
  return { store: new S3Store(sdk as unknown as S3Client), calls };
}

function s3Error(name: string, status: number): Error {
  const e = new Error(name);
  e.name = name;
  (e as unknown as { $metadata: { httpStatusCode: number } }).$metadata = { httpStatusCode: status };
  return e;
}

async function collect(gen: AsyncIterable<Buffer>): Promise<number[]> {
  const out: number[] = [];
  for await (const b of gen) out.push(b.length);
  return out;
}

describe("partsOf", () => {
  it("cuts a stream into whole parts with a shorter last one, whatever the chunk sizes", async () => {
    const chunks = [Buffer.alloc(3), Buffer.alloc(9), Buffer.alloc(1), Buffer.alloc(4)];
    expect(await collect(partsOf(Readable.from(chunks), 5))).toEqual([5, 5, 5, 2]);
  });

  it("yields nothing for an empty stream and one part for an exact fit", async () => {
    expect(await collect(partsOf(Readable.from([]), 5))).toEqual([]);
    expect(await collect(partsOf(Readable.from([Buffer.alloc(10)]), 5))).toEqual([5, 5]);
  });

  it("keeps the bytes in order", async () => {
    const all = Buffer.from("abcdefghijklmnopqrstuvwxyz");
    const parts: Buffer[] = [];
    for await (const p of partsOf(Readable.from([all.subarray(0, 7), all.subarray(7, 8), all.subarray(8)]), 4)) parts.push(p);
    expect(Buffer.concat(parts).toString()).toBe(all.toString());
  });
});

describe("s3ClientOptions", () => {
  it("builds the endpoint, path style and credentials from the resolved config", () => {
    const o = s3ClientOptions(resolveS3Config({ S3_ENDPOINT: "garage:3900", S3_ACCESS_KEY: "ak", S3_SECRET_KEY: "sk", S3_REGION: "garage" }));
    expect(o).toMatchObject({
      endpoint: "http://garage:3900",
      region: "garage",
      forcePathStyle: true,
      credentials: { accessKeyId: "ak", secretAccessKey: "sk" },
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
    });
  });

  it("uses https with no port for a URL endpoint, and brackets an IPv6 host", () => {
    expect(s3ClientOptions(resolveS3Config({ S3_ENDPOINT: "https://s3.example.org", S3_ACCESS_KEY: "a", S3_SECRET_KEY: "b", S3_PATH_STYLE: "false" }))).toMatchObject({
      endpoint: "https://s3.example.org",
      forcePathStyle: false,
    });
    expect(s3ClientOptions(resolveS3Config({ S3_ENDPOINT: "[fd00::5]:3900", S3_ACCESS_KEY: "a", S3_SECRET_KEY: "b" })).endpoint).toBe("http://[fd00::5]:3900");
  });
});

describe("S3Store", () => {
  it("answers false for a missing bucket and throws any other failure", async () => {
    expect(await fakeSdk(() => s3Error("NotFound", 404)).store.bucketExists("b")).toBe(false);
    expect(await fakeSdk(() => ({})).store.bucketExists("b")).toBe(true);
    await expect(fakeSdk(() => s3Error("AccessDenied", 403)).store.bucketExists("b")).rejects.toMatchObject({ code: "AccessDenied" });
  });

  it("gives a missing object the code the callers test for", async () => {
    await expect(fakeSdk(() => s3Error("NotFound", 404)).store.statObject("b", "k")).rejects.toMatchObject({ code: "NotFound" });
    await expect(fakeSdk(() => s3Error("NoSuchKey", 404)).store.getObject("b", "k")).rejects.toMatchObject({ code: "NoSuchKey" });
  });

  it("asks for a byte range for a partial read", async () => {
    const { store, calls } = fakeSdk(() => ({ Body: Readable.from([Buffer.from("x")]) }));
    await store.getPartialObject("b", "k", 100, 50);
    expect(calls[0]).toMatchObject({ name: "GetObjectCommand", input: { Range: "bytes=100-149" } });
  });

  it("sends a Buffer and a sized stream in one PUT with the length and type", async () => {
    const { store, calls } = fakeSdk(() => ({}));
    await store.putObject("b", "k1", Buffer.from("hello"), 5, { "Content-Type": "text/plain" });
    await store.putObject("b", "k2", Readable.from([Buffer.from("abc")]), 3, { "Content-Type": "image/png" });
    expect(calls.map((c) => [c.name, c.input.ContentLength, c.input.ContentType])).toEqual([
      ["PutObjectCommand", 5, "text/plain"],
      ["PutObjectCommand", 3, "image/png"],
    ]);
  });

  it("sends a small stream of unknown length in one PUT", async () => {
    const { store, calls } = fakeSdk(() => ({}));
    await store.putObject("b", "k", Readable.from([Buffer.alloc(10)]), undefined, { "Content-Type": "application/gzip" });
    expect(calls.map((c) => c.name)).toEqual(["PutObjectCommand"]);
    expect(calls[0]!.input.ContentLength).toBe(10);
  });

  it("sends a large stream of unknown length in parts, in order, then completes", async () => {
    const { store, calls } = fakeSdk((name, input) => {
      if (name === "CreateMultipartUploadCommand") return { UploadId: "u1" };
      if (name === "UploadPartCommand") return { ETag: `"e${String(input.PartNumber)}"` };
      return {};
    });
    const total = S3_PART_BYTES * 2 + 123;
    await store.putObject("b", "k", Readable.from([Buffer.alloc(total)]), undefined, {});
    expect(calls.map((c) => c.name)).toEqual([
      "CreateMultipartUploadCommand",
      "UploadPartCommand",
      "UploadPartCommand",
      "UploadPartCommand",
      "CompleteMultipartUploadCommand",
    ]);
    expect(calls.filter((c) => c.name === "UploadPartCommand").map((c) => c.input.ContentLength)).toEqual([S3_PART_BYTES, S3_PART_BYTES, 123]);
    expect(calls[4]!.input.MultipartUpload).toEqual({ Parts: [{ ETag: '"e1"', PartNumber: 1 }, { ETag: '"e2"', PartNumber: 2 }, { ETag: '"e3"', PartNumber: 3 }] });
  });

  it("aborts the multipart upload when a part fails, and reports the failure", async () => {
    const { store, calls } = fakeSdk((name, input) => {
      if (name === "CreateMultipartUploadCommand") return { UploadId: "u1" };
      if (name === "UploadPartCommand" && input.PartNumber === 2) return s3Error("InternalError", 500);
      return { ETag: '"e"' };
    });
    await expect(store.putObject("b", "k", Readable.from([Buffer.alloc(S3_PART_BYTES * 3)]))).rejects.toMatchObject({ code: "InternalError" });
    expect(calls.map((c) => c.name)).toContain("AbortMultipartUploadCommand");
    expect(calls.map((c) => c.name)).not.toContain("CompleteMultipartUploadCommand");
  });

  it("lists every page", async () => {
    const { store, calls } = fakeSdk((_n, input) =>
      input.ContinuationToken
        ? { Contents: [{ Key: "p/2", Size: 2 }], IsTruncated: false }
        : { Contents: [{ Key: "p/1", Size: 1, LastModified: new Date(0) }], IsTruncated: true, NextContinuationToken: "t" },
    );
    const got = [];
    for await (const o of store.listObjectsV2("b", "p/", true)) got.push(o);
    expect(got).toEqual([{ name: "p/1", size: 1, lastModified: new Date(0) }, { name: "p/2", size: 2, lastModified: undefined }]);
    expect(calls.map((c) => c.input.Prefix)).toEqual(["p/", "p/"]);
  });
});
