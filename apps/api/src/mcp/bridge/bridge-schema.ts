import { z } from "zod";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import type { BridgeTool } from "./bridge.types";

/** The strict Zod object a tool's arguments are validated with. */
export function strictInput(tool: BridgeTool) {
  return tool.input.strict();
}

/**
 * The JSON Schema the MCP client sees, generated from the same Zod object the
 * arguments are validated with, so the two cannot drift. Inlined (no $ref) and
 * without the `$schema` marker, which is what MCP clients expect.
 */
export function toInputSchema(tool: BridgeTool): Tool["inputSchema"] {
  // io: "input" describes what a client sends (defaults optional); "unrepresentable: any" keeps odd types from throwing.
  const schema = z.toJSONSchema(strictInput(tool), {
    target: "draft-7",
    io: "input",
    reused: "inline",
    unrepresentable: "any",
  }) as Record<string, unknown>;
  delete schema.$schema;
  return schema as Tool["inputSchema"];
}
