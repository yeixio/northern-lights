/**
 * A small MCP server (Streamable HTTP, answered as plain JSON, no sessions):
 * initialize, ping, tools/list and tools/call. That is all an assistant needs
 * to manage a site, and it keeps a whole SDK out of the server. The tools
 * themselves, and who may call which, are in server/assistants.ts.
 */

export const SUPPORTED_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];

export type JsonSchema = { type: "object"; properties: Record<string, unknown>; required?: string[]; additionalProperties?: boolean };

export interface McpTool {
  name: string;
  title: string;
  description: string;
  inputSchema: JsonSchema;
  /** Only reads; changes nothing. */
  readOnly: boolean;
  /** Removes or undoes something that can't be put back. */
  destructive: boolean;
}

type Rpc = { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown };
export type RpcResponse = { jsonrpc: "2.0"; id: string | number | null; result?: unknown; error?: { code: number; message: string } };

/** Most a tool's answer may be, in characters: more is cut, with a note, so one call can't flood the conversation. */
const MAX_TEXT = 100_000;

const fail = (id: RpcResponse["id"], code: number, message: string): RpcResponse => ({ jsonrpc: "2.0", id, error: { code, message } });
const ok = (id: RpcResponse["id"], result: unknown): RpcResponse => ({ jsonrpc: "2.0", id, result });

const validId = (id: unknown): id is string | number => typeof id === "string" || (typeof id === "number" && Number.isFinite(id));

type Prop = { type?: string | string[]; enum?: unknown[]; maxLength?: number; minimum?: number; maximum?: number };

const typeOf = (v: unknown) => (v === null ? "null" : Number.isInteger(v) ? "integer" : typeof v);

/** Checks a tool's arguments against its (flat) schema: known names, simple types, enums and limits. */
export function checkArgs(schema: JsonSchema, args: unknown): string | null {
  if (args === undefined || args === null) args = {};
  if (typeof args !== "object" || Array.isArray(args)) return "Arguments must be an object.";
  const a = args as Record<string, unknown>;
  for (const name of schema.required ?? []) if (!(name in a)) return `${name} is required.`;
  for (const [name, value] of Object.entries(a)) {
    const prop = schema.properties[name] as Prop | undefined;
    if (!prop) return `Unknown argument: ${name}.`;
    if (prop.type) {
      const types = ([] as string[]).concat(prop.type);
      const got = typeOf(value);
      if (!types.includes(got) && !(got === "integer" && types.includes("number"))) return `${name} must be a ${types.join(" or ")}.`;
    }
    if (prop.enum && !prop.enum.includes(value)) return `${name} must be one of ${prop.enum.join(", ")}.`;
    if (prop.maxLength && typeof value === "string" && value.length > prop.maxLength) return `${name} is too long.`;
    if (typeof value === "number" && ((prop.minimum !== undefined && value < prop.minimum) || (prop.maximum !== undefined && value > prop.maximum))) {
      return `${name} must be between ${prop.minimum ?? "-∞"} and ${prop.maximum ?? "∞"}.`;
    }
  }
  return null;
}

const describe = (t: McpTool) => ({
  name: t.name,
  title: t.title,
  description: t.description,
  inputSchema: t.inputSchema,
  annotations: { title: t.title, readOnlyHint: t.readOnly, destructiveHint: t.destructive, idempotentHint: t.readOnly, openWorldHint: false },
});

export function asText(value: unknown): string {
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 1);
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}\n… cut at ${MAX_TEXT} characters; ask for less (a filter or one item).` : text;
}

export interface McpServer {
  info: { name: string; title: string; version: string };
  instructions: string;
  /** The tools this caller may use right now. */
  tools: () => Promise<McpTool[]>;
  /** Runs a tool whose arguments were checked. Answers text, and whether it is an error. */
  call: (tool: McpTool, args: Record<string, unknown>) => Promise<{ text: string; isError?: boolean }>;
}

/** Answers one JSON-RPC message, or null for a notification (which gets no answer). */
export async function handleMessage(msg: unknown, server: McpServer): Promise<RpcResponse | null> {
  if (!msg || typeof msg !== "object" || Array.isArray(msg)) return fail(null, -32600, "Invalid request");
  const { jsonrpc, id, method, params } = msg as Rpc;
  if (jsonrpc !== "2.0" || typeof method !== "string") return fail(validId(id) ? id : null, -32600, "Invalid request");
  // Notifications (no id), such as notifications/initialized, need nothing back.
  if (id === undefined) return null;
  if (!validId(id)) return fail(null, -32600, "Invalid request");
  const p = (params && typeof params === "object" ? params : {}) as Record<string, unknown>;

  switch (method) {
    case "initialize": {
      const asked = typeof p.protocolVersion === "string" ? p.protocolVersion : "";
      return ok(id, {
        protocolVersion: SUPPORTED_VERSIONS.includes(asked) ? asked : SUPPORTED_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: server.info,
        instructions: server.instructions,
      });
    }
    case "ping":
      return ok(id, {});
    case "tools/list":
      return ok(id, { tools: (await server.tools()).map(describe) });
    case "tools/call": {
      const tool = (await server.tools()).find((t) => t.name === p.name);
      if (!tool) return ok(id, { content: [{ type: "text", text: `There is no tool called ${String(p.name)} that this connection may use.` }], isError: true });
      const problem = checkArgs(tool.inputSchema, p.arguments);
      if (problem) return ok(id, { content: [{ type: "text", text: problem }], isError: true });
      const out = await server.call(tool, (p.arguments ?? {}) as Record<string, unknown>);
      return ok(id, { content: [{ type: "text", text: asText(out.text) }], ...(out.isError && { isError: true }) });
    }
    default:
      return fail(id, -32601, `Method not found: ${method}`);
  }
}
