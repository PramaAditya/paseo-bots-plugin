import { createHash, randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { callDiscoveredTool, discover, withConnectMcp } from "./connect-mcp.ts";
import { connectFetch } from "./connect-oauth.ts";
import { ConnectError, composioCredential, type ConnectCredential, type ConnectProvider } from "./connect-provider.ts";
import type { ConnectedApp } from "../shared/connect.ts";

const api = "https://backend.composio.dev/api/v3.1";
const dashboard = "https://dashboard.composio.dev";
const signInRoutes = new Set([
  "/cli/create-session", "/cli/get-session", "/auth/session/info", "/org/consumer/project/resolve", "/tool_router/session",
]);
const mcpOrigins = new Set(["https://app.composio.dev", "https://backend.composio.dev", "https://mcp.composio.dev"]);
const nonEmpty = z.string().min(1);
const slug = z.string().max(100).regex(/^[a-z0-9_-]+$/i);
type Credential = z.infer<typeof composioCredential>;

const readTools = [
  "GITHUB_GET_THE_AUTHENTICATED_USER", "GITHUB_LIST_ORGANIZATIONS_FOR_THE_AUTHENTICATED_USER",
  "GITHUB_LIST_ORGANIZATIONS_FOR_A_USER", "GITHUB_LIST_REPOSITORIES_FOR_THE_AUTHENTICATED_USER",
  "GITHUB_LIST_REPOSITORIES_FOR_A_USER", "GITHUB_LIST_PUBLIC_REPOSITORIES", "GITHUB_GET_A_REPOSITORY", "GITHUB_SEARCH_REPOSITORIES",
  "GITHUB_LIST_REPOSITORY_ISSUES", "NOTION_SEARCH_NOTION_PAGE", "NOTION_GET_PAGE_MARKDOWN",
  "NOTION_RETRIEVE_PAGE", "NOTION_FETCH_DATA", "NOTION_FETCH_COMMENTS",
  "GOOGLEDRIVE_LIST_FILES", "GOOGLEDOCS_GET_DOCUMENT_BY_ID", "GOOGLESHEETS_BATCH_GET",
  "GMAIL_FETCH_EMAILS", "GOOGLECALENDAR_EVENTS_LIST",
];
const allowed = new Set(readTools);

function scope(credential: Pick<Credential, "userKey" | "orgId" | "projectId">) {
  return { "x-user-api-key": credential.userKey, "x-org-id": credential.orgId, "x-project-id": credential.projectId };
}

function composio(raw: ConnectCredential): Credential {
  if (raw.kind !== "composio") throw new ConnectError("reauthorize");
  return raw;
}

function mcpEndpoint(value: string, expectedSession?: string) {
  const url = new URL(value);
  const session = /^\/tool_router\/(?:v[0-9]+(?:\.[0-9]+)?\/)?(trs_[A-Za-z0-9_-]+)\/mcp\/?$/.exec(url.pathname)?.[1];
  const reason = !mcpOrigins.has(url.origin) ? "unrecognized MCP origin"
    : url.username || url.password || url.search || url.hash ? "unexpected MCP URL components"
    : !session ? "unrecognized MCP route"
    : expectedSession !== undefined && session !== expectedSession ? "MCP URL does not match the created session"
    : undefined;
  if (reason) {
    console.warn("[Composio] /tool_router/session: " + reason);
    throw new ConnectError("failed");
  }
  return url.href;
}

export function composioManageUrl(space: string) {
  return dashboard + "/" + encodeURIComponent(space) + "/~/connect/apps";
}

export function createComposioProvider(fetcher = connectFetch, pollInterval = 2_000): ConnectProvider {
  async function request<T>(path: string, schema: z.ZodType<T>, init: RequestInit) {
    const route = path.split("?", 1)[0];
    function report(reason: string) {
      if (!init.signal?.aborted && signInRoutes.has(route)) console.warn(`[Composio] ${route}: ${reason}`);
    }
    const response = await fetcher(api + path, init).catch((error: unknown) => {
      report(error instanceof ConnectError && error.state === "proxy_failed" ? "proxy failure" : "request failed");
      throw error;
    });
    if (!response.ok) {
      report("HTTP " + response.status);
      await response.body?.cancel();
      if (response.status === 401) throw new ConnectError("reauthorize");
      if (response.status === 407) throw new ConnectError("proxy_failed");
      throw new ConnectError("failed");
    }
    const payload: unknown = await response.json().catch(() => {
      report("invalid JSON");
      throw new ConnectError("failed");
    });
    const parsed = schema.safeParse(payload);
    if (!parsed.success) {
      const fields = parsed.error.issues.map(({ path }) => path.join(".")).filter(Boolean);
      report(fields.length ? "invalid response fields " + fields.join(", ") : "invalid response");
      throw new ConnectError("failed");
    }
    return parsed.data;
  }

  async function toolkit(name: string, credential: Credential, signal: AbortSignal): Promise<ConnectedApp> {
    const label = name.split(/[-_]/).map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(" ");
    const headers = scope(credential);
    const metadata = await request("/toolkits/" + name,
      z.object({ name: nonEmpty.max(200) }), { signal, headers }).catch((error: unknown) => {
      if (error instanceof ConnectError && error.state === "proxy_failed") throw error;
    });
    signal.throwIfAborted();
    return { slug: name, name: metadata?.name ?? label };
  }

  return {
    async inspect() { return "ready"; },
    async authorize(_app, { signal, onUrl, commit }) {
      const verifier = randomBytes(32).toString("base64url");
      const login = await request("/cli/create-session", z.object({
        id: nonEmpty.max(300), expiresAt: z.iso.datetime({ offset: true }), code_challenge_method: z.literal("S256"),
      }), {
        signal, method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ scope: "user", source: "Paseo Bots", code_challenge_method: "S256",
          code_challenge: createHash("sha256").update(verifier).digest("base64url") }),
      });
      const remaining = Date.parse(login.expiresAt) - Date.now();
      if (remaining <= 0) throw new ConnectError("timed_out");
      const timeout = AbortSignal.timeout(Math.min(remaining, 10 * 60_000));
      const approval = AbortSignal.any([signal, timeout]);
      onUrl(dashboard + "/?" + new URLSearchParams({ cliKey: login.id }));
      let userKey: string;
      try {
        for (;;) {
          await delay(pollInterval, undefined, { signal: approval });
          const linked = await request("/cli/get-session?" + new URLSearchParams({ id: login.id }),
            z.object({ status: nonEmpty, api_key: nonEmpty.nullish() }), { signal: approval, headers: { "x-cli-session-secret": verifier } });
          if (linked.status === "pending") continue;
          if (linked.status === "expired") throw new ConnectError("timed_out");
          if (linked.status !== "linked" || !linked.api_key) {
            console.warn("[Composio] /cli/get-session: terminal response did not contain a linked credential");
            throw new ConnectError("failed");
          }
          userKey = linked.api_key;
          break;
        }
      } catch (error) {
        if (!signal.aborted && timeout.aborted) throw new ConnectError("timed_out");
        throw error;
      }
      const user = { "x-user-api-key": userKey };
      const { project: { org }, org_member } = await request("/auth/session/info", z.object({
        project: z.object({ org: z.object({ id: slug, slug: slug.nullish() }) }),
        org_member: z.object({ email: z.email() }),
      }), { signal, headers: user });
      const consumer = await request("/org/consumer/project/resolve", z.object({
        org_id: slug.optional(), project_nano_id: nonEmpty, consumer_user_id: nonEmpty,
      }), { signal, method: "POST", headers: { ...user, "x-org-id": org.id } });
      const identity = { userKey, orgId: consumer.org_id ?? org.id, projectId: consumer.project_nano_id };
      const session = await request("/tool_router/session", z.object({ session_id: nonEmpty, mcp: z.object({ url: z.url() }) }), {
        signal, method: "POST", headers: { ...scope(identity), "content-type": "application/json" },
        body: JSON.stringify({
          user_id: consumer.consumer_user_id,
          instant: false,
          tags: ["readOnlyHint"],
          preload: { tools: readTools },
          manage_connections: { enable: false, enable_connection_removal: false },
          workbench: { enable: false, enable_proxy_execution: false },
          proxy_execute: { enable: false },
          search: { enable: false },
          execute: { enable_multi_execute: false },
        }),
      });
      const mcpUrl = mcpEndpoint(session.mcp.url, session.session_id);
      await commit({ kind: "composio", account: org_member.email, ...identity, userId: consumer.consumer_user_id,
        dashboardSpace: org.slug ?? org.id, mcpUrl }).catch((error: unknown) => {
        if (!signal.aborted) console.warn("[Composio] Could not save the host connection");
        throw error;
      });
    },
    async details(raw, { signal }) {
      const credential = composio(raw);
      const headers = scope(credential);
      const page = await request("/org/consumer/connected_toolkits?" + new URLSearchParams({ user_id: credential.userId }),
        z.object({ toolkits: z.array(slug), project_nano_id: nonEmpty.optional(), user_id: nonEmpty.optional() }), { signal, headers }).catch(async (error: unknown) => {
        if (!(error instanceof ConnectError) || error.state !== "reauthorize") throw error;
        // An app-list permission error can coexist with a valid MCP credential.
        await request("/auth/session/info", z.object({}), { signal, headers });
        throw new ConnectError("failed");
      });
      if ((page.project_nano_id !== undefined && page.project_nano_id !== credential.projectId) ||
          (page.user_id !== undefined && page.user_id !== credential.userId)) throw new ConnectError("failed");
      const names = [...new Set(page.toolkits.map((name) => name.toLowerCase()))];
      const apps: ConnectedApp[] = [];
      for (let i = 0; i < names.length; i += 8) {
        apps.push(...await Promise.all(names.slice(i, i + 8).map((name) => toolkit(name, credential, signal))));
      }
      return { apps: apps.sort((a, b) => a.name.localeCompare(b.name)), manageUrl: composioManageUrl(credential.dashboardSpace) };
    },
    tools(_app, raw, { signal }) {
      const credential = composio(raw);
      return withConnectMcp(mcpEndpoint(credential.mcpUrl), scope(credential), signal, async (client) =>
        (await discover(client, signal)).filter(({ name }) => allowed.has(name)), fetcher);
    },
    async read(_app, raw, name, args, { signal }) {
      if (!allowed.has(name)) throw new Error("CONNECT_TOOL_DENIED");
      const credential = composio(raw);
      return withConnectMcp(mcpEndpoint(credential.mcpUrl), scope(credential), signal, async (client) => {
        const result = await callDiscoveredTool(client, name, args, signal);
        if (result.isError) throw new ConnectError("failed");
        return { content: result.content, structuredContent: result.structuredContent };
      }, fetcher);
    },
  };
}
