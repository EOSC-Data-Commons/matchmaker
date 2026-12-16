// @vitest-environment node
// Server code: Node's fetch, Response and AbortSignal, not the DOM's.
import {createServer, type Server} from "node:http";
import type {AddressInfo} from "node:net";

import {http, passthrough} from "msw";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";

import {server as msw} from "../../test/msw/server";
import {
    LLM_TOKEN_METADATA_KEY,
    fetchLlmToken,
    isLoopbackGrpcTarget,
    llmTokenMetadata,
} from "./llmToken";

const SEARCH_API = "http://search.internal:8000";
const ACCESS_TOKEN = "eyJhbGciOiJSUzI1NiJ9.access-token-of-the-user.c2ln";
const LLM_TOKEN = "eyJhbGciOiJSUzI1NiJ9.llm-token-of-the-user.c2ln";

function jsonResponse(status: number, body: unknown): Response {
    return new Response(JSON.stringify(body), {status, headers: {"Content-Type": "application/json"}});
}

function answering(response: Response | (() => Promise<Response>)) {
    return vi.fn<typeof fetch>(async () => (typeof response === "function" ? response() : response));
}

describe("fetchLlmToken", () => {
    let logged: unknown[][];

    beforeEach(() => {
        logged = [];
        for (const level of ["log", "info", "warn", "error"] as const) {
            vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
                logged.push(args);
            });
        }
    });

    afterEach(() => {
        vi.restoreAllMocks();
        // Whatever happened, neither token may reach the logs.
        const text = JSON.stringify(logged);
        expect(text).not.toContain(ACCESS_TOKEN);
        expect(text).not.toContain(LLM_TOKEN);
    });

    it("asks the backend with the access token as a bearer header and returns the token", async () => {
        const fetchImpl = answering(jsonResponse(200, {access_token: LLM_TOKEN, token_type: "Bearer", expires_in: 3000}));

        await expect(fetchLlmToken(SEARCH_API, ACCESS_TOKEN, {fetchImpl})).resolves.toBe(LLM_TOKEN);

        const [url, init] = fetchImpl.mock.calls[0];
        expect(url).toBe(`${SEARCH_API}/auth/llm-token`);
        expect(new Headers(init?.headers).get("Authorization")).toBe(`Bearer ${ACCESS_TOKEN}`);
        expect(new Headers(init?.headers).has("Cookie")).toBe(false);
        expect(init?.redirect).toBe("error");
        expect(init?.signal).toBeInstanceOf(AbortSignal);
    });

    it("stays quiet when the exchange is not configured", async () => {
        const fetchImpl = answering(jsonResponse(404, {detail: "LLM token exchange is not configured"}));
        await expect(fetchLlmToken(SEARCH_API, ACCESS_TOKEN, {fetchImpl})).resolves.toBeUndefined();
        expect(logged).toEqual([]);
    });

    it.each([401, 500, 502, 503, 504])("returns nothing when the backend answers %i", async (status) => {
        const fetchImpl = answering(jsonResponse(status, {detail: "nope"}));
        await expect(fetchLlmToken(SEARCH_API, ACCESS_TOKEN, {fetchImpl})).resolves.toBeUndefined();
    });

    it.each([
        ["no token", {token_type: "Bearer"}],
        ["a token that is not a string", {access_token: 42}],
        ["an empty token", {access_token: ""}],
        ["a token with a space", {access_token: "abc def"}],
        ["a token with a line break", {access_token: "abc\r\nx-injected: 1"}],
        ["a token longer than metadata allows", {access_token: "a".repeat(8193)}],
        ["no object", null],
    ])("refuses an answer with %s", async (_name, body) => {
        const fetchImpl = answering(jsonResponse(200, body));
        await expect(fetchLlmToken(SEARCH_API, ACCESS_TOKEN, {fetchImpl})).resolves.toBeUndefined();
    });

    it("refuses an answer that is not JSON", async () => {
        const fetchImpl = answering(new Response("<html>gateway error</html>", {status: 200}));
        await expect(fetchLlmToken(SEARCH_API, ACCESS_TOKEN, {fetchImpl})).resolves.toBeUndefined();
    });

    it("returns nothing when the backend is unreachable", async () => {
        const fetchImpl = vi.fn<typeof fetch>(async () => {
            throw new TypeError("fetch failed");
        });
        await expect(fetchLlmToken(SEARCH_API, ACCESS_TOKEN, {fetchImpl})).resolves.toBeUndefined();
    });

    it("gives up after the timeout instead of waiting for a slow exchange", async () => {
        const fetchImpl = vi.fn<typeof fetch>((_url, init) => new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
        }));
        const started = Date.now();
        await expect(fetchLlmToken(SEARCH_API, ACCESS_TOKEN, {fetchImpl, timeoutMs: 30})).resolves.toBeUndefined();
        expect(Date.now() - started).toBeLessThan(2_000);
    });
});

describe("fetchLlmToken with Node's fetch", () => {
    let server: Server;
    let baseUrl: string;
    let seen: { path?: string; authorization?: string; cookie?: string }[];

    beforeEach(async () => {
        seen = [];
        vi.spyOn(console, "info").mockImplementation(() => {});
        vi.spyOn(console, "warn").mockImplementation(() => {});
        // Let these requests reach the real server below instead of MSW.
        msw.use(http.all(/^http:\/\/127\.0\.0\.1:\d+\//, () => passthrough()));
        server = createServer((req, res) => {
            seen.push({path: req.url, authorization: req.headers.authorization, cookie: req.headers.cookie});
            if (req.url === "/redirecting/auth/llm-token") {
                // Same origin, so a followed redirect would carry the Authorization header along.
                res.writeHead(307, {Location: "/collected"}).end();
            } else if (req.url === "/slow/auth/llm-token") {
                setTimeout(() => res.writeHead(200).end(JSON.stringify({access_token: LLM_TOKEN})), 2_000);
            } else {
                res.writeHead(200, {"Content-Type": "application/json"}).end(JSON.stringify({access_token: LLM_TOKEN}));
            }
        });
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
    });

    it("gets the token", async () => {
        await expect(fetchLlmToken(baseUrl, ACCESS_TOKEN)).resolves.toBe(LLM_TOKEN);
        expect(seen).toEqual([{path: "/auth/llm-token", authorization: `Bearer ${ACCESS_TOKEN}`, cookie: undefined}]);
    });

    it("does not follow a redirect with the access token", async () => {
        await expect(fetchLlmToken(`${baseUrl}/redirecting`, ACCESS_TOKEN)).resolves.toBeUndefined();
        expect(seen.map((r) => r.path)).toEqual(["/redirecting/auth/llm-token"]);
    });

    it("aborts a request that takes longer than the timeout", async () => {
        const started = Date.now();
        await expect(fetchLlmToken(`${baseUrl}/slow`, ACCESS_TOKEN, {timeoutMs: 50})).resolves.toBeUndefined();
        expect(Date.now() - started).toBeLessThan(1_500);
    });
});

describe("isLoopbackGrpcTarget", () => {
    it.each([
        "0.0.0.0:50051",
        "127.0.0.1:50051",
        "127.1.2.3:50051",
        "localhost:50051",
        "LOCALHOST:50051",
        "localhost",
        "[::1]:50051",
        "dns:///localhost:50051",
        "dns:localhost:50051",
        "ipv4:127.0.0.1:50051",
        "ipv6:[::1]:50051",
        "unix:/run/coordinator.sock",
        "unix:///run/coordinator.sock",
    ])("treats %s as this machine", (target) => {
        expect(isLoopbackGrpcTarget(target)).toBe(true);
    });

    it.each([
        "grpc.eosc-coordinator.ethz.ch:443",
        "coordinator:50051",
        "10.0.0.5:50051",
        "192.168.1.10:50051",
        "localhost.example.org:50051",
        "127.0.0.1.example.org:50051",
        "dns:///coordinator:50051",
        "ipv4:127.0.0.1:50051,10.0.0.5:50051",
        "[::1",
        "",
    ])("treats %s as another host", (target) => {
        expect(isLoopbackGrpcTarget(target)).toBe(false);
    });
});

describe("llmTokenMetadata", () => {
    it("carries the token under its own key, apart from authorization", () => {
        const metadata = llmTokenMetadata(LLM_TOKEN);
        expect(metadata.get(LLM_TOKEN_METADATA_KEY)).toEqual([LLM_TOKEN]);
        expect(metadata.get("authorization")).toEqual([]);
    });

    it("is empty without a token", () => {
        expect(llmTokenMetadata(undefined).getMap()).toEqual({});
    });
});
