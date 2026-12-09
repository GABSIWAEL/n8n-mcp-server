import { startServer } from "./server.js";

startServer().catch(() => {
  process.stderr.write("Unable to start the n8n read-only MCP server. Check configuration and try again.\n");
  process.exitCode = 1;
});
