import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import {
  createN8nApiClient,
  N8nApiError,
  readN8nConfig,
} from "./n8n-api.js";

const pageInput = {
  limit: z.number().int().min(1).max(100).default(50).describe("Maximum items to return (1–100)."),
  cursor: z.string().min(1).max(2000).optional().describe("Opaque n8n pagination cursor."),
};

function toolError(error: unknown): { content: [{ type: "text"; text: string }]; isError: true } {
  const message =
    error instanceof N8nApiError
      ? error.message
      : "Unexpected error while requesting n8n API.";
  return { content: [{ type: "text", text: message }], isError: true };
}

function toolResult(value: unknown): { content: [{ type: "text"; text: string }] } {
  return { content: [{ type: "text", text: JSON.stringify(value) }] };
}

export function createMcpServer(api = createN8nApiClient(readN8nConfig())) {
  const server = new McpServer(
    { name: "n8n-readonly", version: "1.0.0" },
    { capabilities: { tools: {} } },
  );
  const readOnlyAnnotations = {
    readOnlyHint: true,
    destructiveHint: false,
    openWorldHint: true,
  } as const;

  server.registerTool(
    "list_workflows",
    {
      title: "List n8n workflows",
      description: "List a bounded page of workflow summaries. Only workflow IDs, names, active state, and tag IDs/names are returned.",
      inputSchema: pageInput,
      annotations: readOnlyAnnotations,
    },
    async (input) => {
      try {
        return toolResult(await api.listWorkflows(input));
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    "get_workflow",
    {
      title: "Get n8n workflow summary",
      description: "Get a workflow's ID, name, active state, tags, and a node name/type/disabled summary. Credentials and node parameters are never returned.",
      inputSchema: {
        id: z.string().min(1).max(200).describe("n8n workflow ID."),
      },
      annotations: readOnlyAnnotations,
    },
    async ({ id }) => {
      try {
        return toolResult(await api.getWorkflow(id));
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    "list_executions",
    {
      title: "List n8n executions",
      description: "List a bounded page of execution metadata. Execution input/output data is excluded.",
      inputSchema: pageInput,
      annotations: readOnlyAnnotations,
    },
    async (input) => {
      try {
        return toolResult(await api.listExecutions(input));
      } catch (error) {
        return toolError(error);
      }
    },
  );

  return server;
}

export async function startServer(): Promise<void> {
  const server = createMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
