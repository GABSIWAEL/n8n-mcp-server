import { describe, expect, it, vi } from "vitest";
import {
  createN8nApiClient,
  readN8nConfig,
  validateBaseUrl,
} from "../src/n8n-api.js";

const apiKey = "test-key-not-for-output";

function makeClient(fetchImpl: typeof fetch) {
  return createN8nApiClient(
    { baseUrl: validateBaseUrl("https://n8n.example.test"), apiKey },
    { fetchImpl },
  );
}

describe("validateBaseUrl", () => {
  it("adds the API path to a valid instance URL and preserves an existing path", () => {
    expect(validateBaseUrl("https://n8n.example.test").href).toBe(
      "https://n8n.example.test/api/v1",
    );
    expect(validateBaseUrl("http://localhost:5678/n8n/api/v1/").href).toBe(
      "http://localhost:5678/n8n/api/v1",
    );
  });

  it.each([
    "ftp://n8n.example.test",
    "not-a-url",
    "https://user:password@n8n.example.test",
    "https://n8n.example.test?token=secret",
    "https://n8n.example.test/#fragment",
    "https://n8n.example.test/api/v2",
  ])("rejects unsafe or invalid URL %s", (value) => {
    expect(() => validateBaseUrl(value)).toThrow();
  });

  it("requires a base URL and API key without exposing a missing secret", () => {
    expect(() => readN8nConfig({ N8N_API_KEY: apiKey })).toThrow(
      "N8N_BASE_URL is required.",
    );
    expect(() =>
      readN8nConfig({ N8N_BASE_URL: "https://n8n.example.test" }),
    ).toThrow("N8N_API_KEY is required.");
  });
});

describe("n8n API responses", () => {
  it("sanitizes workflow list results and sends the API key only as a header", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      expect(String(input)).toBe("https://n8n.example.test/api/v1/workflows?limit=1");
      expect(new Headers(init?.headers).get("X-N8N-API-KEY")).toBe(apiKey);
      return Response.json({
        data: [
          {
            id: "workflow-1",
            name: "Public name",
            active: true,
            tags: [{ id: "tag-1", name: "sales", secret: "tag-secret" }],
            credentials: { password: "credential-secret" },
            nodes: [{ parameters: { token: "node-secret" } }],
          },
        ],
        nextCursor: "next-page",
        secret: "response-secret",
      });
    });

    const result = await makeClient(fetchMock).listWorkflows({ limit: 1 });
    expect(result).toEqual({
      data: [
        {
          id: "workflow-1",
          name: "Public name",
          active: true,
          tags: [{ id: "tag-1", name: "sales" }],
        },
      ],
      nextCursor: "next-page",
    });
    expect(JSON.stringify(result)).not.toContain("secret");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("returns only an allowlisted workflow detail and bounded node summaries", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      Response.json({
        id: "workflow-2",
        name: "Private details",
        active: false,
        tags: [{ name: "ops" }],
        credentials: { apiKey: "credential-secret" },
        nodes: [
          {
            name: "HTTP Request",
            type: "n8n-nodes-base.httpRequest",
            disabled: true,
            parameters: { url: "https://example.test", token: "node-secret" },
          },
        ],
        connections: { hidden: true },
      }),
    );

    const result = await makeClient(fetchMock).getWorkflow("workflow-2");
    expect(result).toEqual({
      id: "workflow-2",
      name: "Private details",
      active: false,
      tags: [{ name: "ops" }],
      nodeCount: 1,
      nodes: [
        {
          name: "HTTP Request",
          type: "n8n-nodes-base.httpRequest",
          disabled: true,
        },
      ],
      nodesTruncated: false,
    });
    expect(JSON.stringify(result)).not.toContain("secret");
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain(
      "/workflows/workflow-2",
    );
  });

  it("caps workflow node summaries even when the response contains more nodes", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      Response.json({
        id: "workflow-large",
        name: "Large workflow",
        nodes: Array.from({ length: 101 }, (_, index) => ({
          name: `Node ${index}`,
          type: "n8n-nodes-base.noOp",
          parameters: { secret: "not-returned" },
        })),
      }),
    );

    const result = await makeClient(fetchMock).getWorkflow("workflow-large");
    expect(result.nodeCount).toBe(101);
    expect(result.nodes).toHaveLength(100);
    expect(result.nodesTruncated).toBe(true);
    expect(JSON.stringify(result)).not.toContain("not-returned");
  });

  it("requests only bounded execution metadata and strips execution data", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input));
      expect(url.searchParams.get("limit")).toBe("100");
      expect(url.searchParams.get("includeData")).toBe("false");
      return Response.json({
        data: [
          {
            id: "execution-1",
            status: "success",
            mode: "manual",
            startedAt: "2026-01-01T00:00:00Z",
            stoppedAt: "2026-01-01T00:00:01Z",
            workflowData: { id: "workflow-3", name: "Flow", nodes: ["secret"] },
            data: { resultData: { runData: "execution-secret" } },
            apiKey: "response-secret",
          },
        ],
      });
    });

    const result = await makeClient(fetchMock).listExecutions({ limit: 200 });
    expect(result.data).toEqual([
      {
        id: "execution-1",
        status: "success",
        mode: "manual",
        startedAt: "2026-01-01T00:00:00Z",
        stoppedAt: "2026-01-01T00:00:01Z",
        workflowId: "workflow-3",
        workflowName: "Flow",
      },
    ]);
    expect(JSON.stringify(result)).not.toContain("secret");
  });

  it("maps API status errors without returning response bodies or the API key", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      new Response(JSON.stringify({ message: `sensitive ${apiKey}` }), {
        status: 403,
      }),
    );

    await expect(makeClient(fetchMock).listWorkflows()).rejects.toThrow(
      "lacks permission",
    );
    await expect(makeClient(fetchMock).listWorkflows()).rejects.not.toThrow(
      apiKey,
    );
  });

  it("handles invalid JSON and network failures with safe messages", async () => {
    const invalidJson = vi.fn<typeof fetch>(async () =>
      new Response("not-json", {
        headers: { "content-type": "application/json" },
      }),
    );
    await expect(makeClient(invalidJson).listWorkflows()).rejects.toThrow(
      "invalid JSON",
    );

    const failedFetch = vi.fn<typeof fetch>(async () => {
      throw new Error(`connection failed with ${apiKey}`);
    });
    await expect(makeClient(failedFetch).listWorkflows()).rejects.toThrow(
      "Unable to connect",
    );
    await expect(makeClient(failedFetch).listWorkflows()).rejects.not.toThrow(
      apiKey,
    );

    const timedOutFetch = vi.fn<typeof fetch>(async () => {
      throw new DOMException("timeout", "TimeoutError");
    });
    await expect(makeClient(timedOutFetch).listWorkflows()).rejects.toThrow(
      "timed out",
    );
  });
});
