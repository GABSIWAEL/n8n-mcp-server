# n8n Read-only MCP Server

A stdio MCP server for read-only access to n8n workflow summaries and execution metadata. It uses the official `@modelcontextprotocol/sdk`, Zod, Node.js 20+, and native `fetch`.

## Requirements

- Node.js 20 or newer
- An n8n instance with the public API enabled (n8n Cloud Starter/Pro/Enterprise or self-hosted)

## Install, build, and test

```sh
npm ci
npm run build
npm test
npm run lint
```

## Configuration

Set these environment variables in the process that launches the server:

- `N8N_BASE_URL`: your n8n instance URL, optionally including its reverse-proxy path or `/api/v1` (for example `https://team.example.com/n8n` or `https://team.example.com/n8n/api/v1`).
- `N8N_API_KEY`: an n8n API key. Keep it in a secret manager or local environment configuration; do not commit it.

The server validates that the URL is absolute HTTP(S), contains no URL credentials, query, or fragment, and targets API v1. If no `/api/v1` suffix is provided, the server adds it. HTTPS is recommended except for trusted local development.

### Create a least-privilege API key

In n8n, open **Settings → n8n API → Create an API key**. Set a short expiration and, where API-key scopes are available (n8n 2.14.0+ or Enterprise on earlier versions), grant only:

- `workflow:list` — list workflow summaries
- `workflow:read` — retrieve workflow details
- `workflowTags:list` — read workflow tags
- `execution:list` — list executions

Do not grant credential, workflow write/activate/delete, or execution retry/stop/delete scopes. Older n8n versions without API-key scopes may issue broad API keys; use a dedicated account/instance and rotate the key. n8n project-role permissions and API-key scopes are separate controls.

The API key is sent only in the `X-N8N-API-KEY` request header. The server never logs it or includes it in tool output/errors. API response bodies are allowlisted before output, including workflow node summaries that omit parameters, credentials, connections, and execution data.

## Run

For local development, create a private `.env` file based on `.env.example` and load it using your preferred environment manager, or set the variables directly in the shell.

```powershell
$env:N8N_BASE_URL = "https://your-instance.app.n8n.cloud"
$env:N8N_API_KEY = "your-local-secret"
npm start
```

The server communicates over stdio; stdout is reserved for MCP protocol messages. Diagnostics on startup are generic and sent to stderr.

### VS Code / GitHub Copilot MCP configuration

Add a local stdio server configuration to your MCP client and provide secrets through its environment input, not in this file. For VS Code, use `.vscode/mcp.json`:

```json
{
  "servers": {
    "n8n-readonly": {
      "type": "stdio",
      "command": "node",
      "args": ["C:\\path\\to\\n8n-mcp-server\\dist\\index.js"],
      "env": {
        "N8N_BASE_URL": "https://your-instance.app.n8n.cloud",
        "N8N_API_KEY": "${input:n8nApiKey}"
      }
    }
  },
  "inputs": [
    {
      "type": "promptString",
      "id": "n8nApiKey",
      "description": "n8n read-only API key",
      "password": true
    }
  ]
}
```

Replace the example instance URL and local path. Install/build the project first so `dist/index.js` exists. Copilot clients that use a different MCP configuration format should use the same command, arguments, and environment variables; pass the key as a secret environment input.

## Tools

- `list_workflows`: returns workflow ID, name, active state, and tag ID/name for one page.
- `get_workflow`: returns workflow ID, name, active state, tags, and up to 100 node name/type/disabled summaries.
- `list_executions`: returns one page of execution metadata, with execution data excluded.

List tools accept `limit` (1–100, default 50) and an optional opaque pagination `cursor`. Requests time out after 10 seconds, responses are capped at 2 MiB, and no tool accepts a URL or triggers/changes a workflow.

## References

- [n8n API authentication and scopes](https://docs.n8n.io/connect/n8n-api/authentication/)
- [n8n API pagination](https://docs.n8n.io/connect/n8n-api/pagination/)
- [MCP TypeScript SDK v1 documentation](https://ts.sdk.modelcontextprotocol.io/)
