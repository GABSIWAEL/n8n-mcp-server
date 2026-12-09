export const DEFAULT_PAGE_SIZE = 50;
export const MAX_PAGE_SIZE = 100;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_CURSOR_LENGTH = 2_000;

export interface N8nConfig {
  baseUrl: URL;
  apiKey: string;
}

export interface WorkflowSummary {
  id: string;
  name: string;
  active: boolean | null;
  tags: Array<{ id?: string; name?: string }>;
}

export interface WorkflowDetails extends WorkflowSummary {
  nodeCount: number;
  nodes: Array<{ name: string; type: string; disabled: boolean }>;
  nodesTruncated: boolean;
}

export interface ExecutionSummary {
  id: string;
  status: string | null;
  mode: string | null;
  startedAt: string | null;
  stoppedAt: string | null;
  workflowId: string | null;
  workflowName: string | null;
}

export interface Page<T> {
  data: T[];
  nextCursor: string | null;
}

export interface FetchOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export class N8nApiError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "N8nApiError";
  }
}

export function validateBaseUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("N8N_BASE_URL must be a valid absolute URL.");
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("N8N_BASE_URL must use HTTP or HTTPS.");
  }
  if (url.username || url.password) {
    throw new Error("N8N_BASE_URL must not contain credentials.");
  }
  if (url.search || url.hash) {
    throw new Error("N8N_BASE_URL must not contain a query string or fragment.");
  }

  const path = url.pathname.replace(/\/+$/, "");
  if (/\/api\/v\d+$/i.test(path) && !/\/api\/v1$/i.test(path)) {
    throw new Error("N8N_BASE_URL must use the n8n API v1 path.");
  }
  if (!/\/api\/v1$/i.test(path)) {
    url.pathname = `${path}/api/v1`;
  } else {
    url.pathname = path;
  }
  return url;
}

export function readN8nConfig(
  env: NodeJS.ProcessEnv = process.env,
): N8nConfig {
  const baseUrlValue = env.N8N_BASE_URL?.trim();
  const apiKey = env.N8N_API_KEY?.trim();
  if (!baseUrlValue) {
    throw new Error("N8N_BASE_URL is required.");
  }
  if (!apiKey) {
    throw new Error("N8N_API_KEY is required.");
  }
  return { baseUrl: validateBaseUrl(baseUrlValue), apiKey };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function sanitizeTags(value: unknown): Array<{ id?: string; name?: string }> {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.flatMap((tag: unknown) => {
    if (!isRecord(tag)) {
      return [];
    }
    const id = asString(tag.id);
    const name = asString(tag.name);
    if (id === null && name === null) {
      return [];
    }
    return [{ ...(id === null ? {} : { id }), ...(name === null ? {} : { name }) }];
  });
}

function sanitizeWorkflowSummary(value: unknown): WorkflowSummary {
  const workflow = isRecord(value) ? value : {};
  return {
    id: asString(workflow.id) ?? "",
    name: asString(workflow.name) ?? "",
    active: typeof workflow.active === "boolean" ? workflow.active : null,
    tags: sanitizeTags(workflow.tags),
  };
}

function sanitizeWorkflowDetails(value: unknown): WorkflowDetails {
  const workflow = isRecord(value) ? value : {};
  const summary = sanitizeWorkflowSummary(workflow);
  const rawNodes = Array.isArray(workflow.nodes) ? workflow.nodes : [];
  const nodes = rawNodes.slice(0, MAX_PAGE_SIZE).flatMap((node: unknown) => {
    if (!isRecord(node)) {
      return [];
    }
    return [
      {
        name: asString(node.name) ?? "",
        type: asString(node.type) ?? "",
        disabled: node.disabled === true,
      },
    ];
  });
  return {
    ...summary,
    nodeCount: rawNodes.length,
    nodes,
    nodesTruncated: rawNodes.length > MAX_PAGE_SIZE,
  };
}

function sanitizeExecution(value: unknown): ExecutionSummary {
  const execution = isRecord(value) ? value : {};
  const workflowData = isRecord(execution.workflowData)
    ? execution.workflowData
    : {};
  return {
    id: asString(execution.id) ?? "",
    status: asString(execution.status),
    mode: asString(execution.mode),
    startedAt: asString(execution.startedAt),
    stoppedAt: asString(execution.stoppedAt),
    workflowId:
      asString(execution.workflowId) ?? asString(workflowData.id),
    workflowName:
      asString(execution.workflowName) ?? asString(workflowData.name),
  };
}

function boundedLimit(limit: number): number {
  if (!Number.isInteger(limit) || limit < 1) {
    throw new Error("Page size must be an integer from 1 to 100.");
  }
  return Math.min(limit, MAX_PAGE_SIZE);
}

function validateCursor(cursor: string | undefined): string | undefined {
  if (cursor === undefined) {
    return undefined;
  }
  if (cursor.length === 0 || cursor.length > MAX_CURSOR_LENGTH) {
    throw new Error("Cursor must contain between 1 and 2000 characters.");
  }
  return cursor;
}

async function readJsonBounded(response: Response): Promise<unknown> {
  const contentLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > MAX_RESPONSE_BYTES) {
    throw new N8nApiError("n8n API response exceeded the size limit.");
  }

  if (!response.body) {
    throw new N8nApiError("n8n API returned an empty response.");
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      totalBytes += value.byteLength;
      if (totalBytes > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        throw new N8nApiError("n8n API response exceeded the size limit.");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  try {
    return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
  } catch {
    throw new N8nApiError("n8n API returned invalid JSON.");
  }
}

function responseError(status: number): N8nApiError {
  if (status === 401) {
    return new N8nApiError("n8n rejected the API key (HTTP 401).");
  }
  if (status === 403) {
    return new N8nApiError("The API key lacks permission for this request (HTTP 403).");
  }
  if (status === 404) {
    return new N8nApiError("The requested n8n resource was not found (HTTP 404).");
  }
  if (status === 429) {
    return new N8nApiError("n8n rate-limited the request (HTTP 429).");
  }
  if (status >= 500) {
    return new N8nApiError(`n8n returned a server error (HTTP ${status}).`);
  }
  return new N8nApiError(`n8n rejected the request (HTTP ${status}).`);
}

function readPage<T>(
  value: unknown,
  sanitize: (entry: unknown) => T,
  limit: number,
): Page<T> {
  if (!isRecord(value) || !Array.isArray(value.data)) {
    throw new N8nApiError("n8n API returned an unexpected response format.");
  }
  const cursor = asString(value.nextCursor);
  return {
    data: value.data.slice(0, limit).map(sanitize),
    nextCursor:
      cursor !== null && cursor.length > 0 && cursor.length <= MAX_CURSOR_LENGTH
        ? cursor
        : null,
  };
}

export function createN8nApiClient(
  config: N8nConfig,
  options: FetchOptions = {},
) {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 10_000;

  async function get(path: string, query: Record<string, string>): Promise<unknown> {
    const url = new URL(path, config.baseUrl.href.endsWith("/") ? config.baseUrl : `${config.baseUrl.href}/`);
    for (const [key, value] of Object.entries(query)) {
      url.searchParams.set(key, value);
    }

    let response: Response;
    try {
      response = await fetchImpl(url, {
        method: "GET",
        headers: {
          Accept: "application/json",
          "X-N8N-API-KEY": config.apiKey,
        },
        signal: AbortSignal.timeout(timeoutMs),
        redirect: "error",
      });
    } catch (error) {
      if (error instanceof Error && error.name === "TimeoutError") {
        throw new N8nApiError("n8n API request timed out.");
      }
      throw new N8nApiError("Unable to connect to n8n API.");
    }

    if (!response.ok) {
      try {
        await response.body?.cancel();
      } catch {
        // Preserve the status-based error even if the response body cannot be cancelled.
      }
      throw responseError(response.status);
    }

    try {
      return await readJsonBounded(response);
    } catch (error) {
      if (error instanceof N8nApiError) {
        throw error;
      }
      if (error instanceof Error && error.name === "TimeoutError") {
        throw new N8nApiError("n8n API request timed out.");
      }
      throw new N8nApiError("Unable to read the n8n API response.");
    }
  }

  return {
    async listWorkflows(
      input: { limit?: number | undefined; cursor?: string | undefined } = {},
    ): Promise<Page<WorkflowSummary>> {
      const limit = boundedLimit(input.limit ?? DEFAULT_PAGE_SIZE);
      const cursor = validateCursor(input.cursor);
      const query: Record<string, string> = { limit: String(limit) };
      if (cursor !== undefined) {
        query.cursor = cursor;
      }
      return readPage(await get("workflows", query), sanitizeWorkflowSummary, limit);
    },

    async getWorkflow(id: string): Promise<WorkflowDetails> {
      if (id.length < 1 || id.length > 200) {
        throw new Error("Workflow ID must contain between 1 and 200 characters.");
      }
      const value = await get(`workflows/${encodeURIComponent(id)}`, {});
      const workflow =
        isRecord(value) && isRecord(value.data) ? value.data : value;
      if (!isRecord(workflow)) {
        throw new N8nApiError("n8n API returned an unexpected workflow format.");
      }
      return sanitizeWorkflowDetails(workflow);
    },

    async listExecutions(
      input: { limit?: number | undefined; cursor?: string | undefined } = {},
    ): Promise<Page<ExecutionSummary>> {
      const limit = boundedLimit(input.limit ?? DEFAULT_PAGE_SIZE);
      const cursor = validateCursor(input.cursor);
      const query: Record<string, string> = {
        limit: String(limit),
        includeData: "false",
      };
      if (cursor !== undefined) {
        query.cursor = cursor;
      }
      return readPage(await get("executions", query), sanitizeExecution, limit);
    },
  };
}
