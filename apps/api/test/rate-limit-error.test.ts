import { describe, expect, it, vi } from "vitest";
import type { ArgumentsHost, HttpServer } from "@nestjs/common";
import { BaseExceptionFilter } from "@nestjs/core";
import { rateLimitError } from "../src/cluster/rate-limit-error";

describe("rate limit error", () => {
  it("is answered by NestJS with its own status and message, not a 500", () => {
    const reply = vi.fn();
    const server = { reply, end: vi.fn(), isHeadersSent: () => false } as unknown as HttpServer;
    const host = { getArgByIndex: () => ({}) } as unknown as ArgumentsHost;
    new BaseExceptionFilter(server).catch(rateLimitError(null, { statusCode: 429, after: "1 minute" }), host);
    expect(reply).toHaveBeenCalledWith({}, { statusCode: 429, message: "Rate limit exceeded, retry in 1 minute" }, 429);
  });
});
