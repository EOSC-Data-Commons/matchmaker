/**
 * The signed-in user's own token for the EGI LLM proxy (EGI Jira EDCWP3-15), which the Coordinator
 * hands to the tool registry so AI tool matching runs as that user instead of on a shared key.
 *
 * The search backend exchanges the user's Check-in access token for it at Check-in (RFC 8693) and
 * keeps it encrypted. Its `GET /auth/llm-token` takes the access token only as a Bearer header and
 * ignores the session cookie, so only this server, which reads the httpOnly cookie, can obtain it.
 * The browser never sees it.
 *
 * Handle it like a password: never log it, never put it in a URL, a response or a gRPC message, and
 * only send it to the Coordinator over TLS or on this machine (`isLoopbackGrpcTarget`).
 */

import * as grpc from "@grpc/grpc-js";

/**
 * gRPC metadata entry that carries the token to the Coordinator. Separate from `authorization`, which
 * carries the Check-in token on other calls. Metadata rather than a message field, so it is not part
 * of what the Coordinator logs or forwards as the request.
 */
export const LLM_TOKEN_METADATA_KEY = "x-llm-token";

/**
 * How long a tool match waits for the token. When it is ready this takes one Check-in userinfo call.
 * The first exchange of a session takes over a minute on Check-in: the match then goes ahead without
 * a token, the backend finishes the exchange regardless, and later matches get it.
 */
export const LLM_TOKEN_TIMEOUT_MS = 3_000;

// A JWT or other bearer token: printable ASCII without spaces, as a gRPC metadata value must be.
const TOKEN_SHAPE = /^[\x21-\x7E]{1,8192}$/;

function errorName(err: unknown): string {
    return err instanceof Error ? err.name : typeof err;
}

/**
 * The user's LLM token from the search backend, or undefined when there is none right now: the
 * exchange is not configured (404, the normal case until it is switched on), not finished yet, the
 * session expired, or the backend did not answer in time. Never throws, never logs a token.
 */
export async function fetchLlmToken(
    searchApiUrl: string,
    accessToken: string,
    {fetchImpl = fetch, timeoutMs = LLM_TOKEN_TIMEOUT_MS}: { fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<string | undefined> {
    try {
        const response = await fetchImpl(`${searchApiUrl}/auth/llm-token`, {
            headers: {Authorization: `Bearer ${accessToken}`, Accept: "application/json"},
            signal: AbortSignal.timeout(timeoutMs),
            // Never replay the access token to wherever a redirect points.
            redirect: "error",
        });
        if (response.status === 404) {
            return undefined;
        }
        if (response.status === 503) {
            console.info("LLM token not ready yet, matching tools without it");
            return undefined;
        }
        if (!response.ok) {
            console.warn(`LLM token unavailable: the search API answered ${response.status}`);
            return undefined;
        }
        const body: unknown = await response.json();
        const token = (body as { access_token?: unknown } | null)?.access_token;
        if (typeof token !== "string" || !TOKEN_SHAPE.test(token)) {
            console.warn("LLM token unavailable: the search API answered without a usable token");
            return undefined;
        }
        return token;
    } catch (err) {
        if (errorName(err) === "TimeoutError") {
            console.info("LLM token not ready yet, matching tools without it");
        } else {
            console.warn(`LLM token unavailable: ${errorName(err)}`);
        }
        return undefined;
    }
}

/**
 * Whether a gRPC target is on this machine, where a plaintext channel does not leave the host.
 * Anything it cannot place, such as a list of addresses or a name other than localhost, counts as
 * remote.
 */
export function isLoopbackGrpcTarget(target: string): boolean {
    let rest = target.trim();
    if (/^unix(-abstract)?:/i.test(rest)) {
        return true;
    }
    rest = rest.replace(/^dns:(\/\/[^/]*)?\/?/i, "").replace(/^ipv[46]:/i, "");
    let host: string;
    if (rest.startsWith("[")) {
        const end = rest.indexOf("]");
        if (end < 0) return false;
        host = rest.slice(1, end);
    } else {
        const colon = rest.lastIndexOf(":");
        host = colon >= 0 ? rest.slice(0, colon) : rest;
    }
    host = host.toLowerCase();
    return host === "localhost" || host === "::1" || host === "0.0.0.0" || /^127(\.\d{1,3}){3}$/.test(host);
}

/** Call metadata carrying the user's LLM token to the Coordinator, empty without one. */
export function llmTokenMetadata(token: string | undefined): grpc.Metadata {
    const metadata = new grpc.Metadata();
    if (token) {
        metadata.set(LLM_TOKEN_METADATA_KEY, token);
    }
    return metadata;
}
