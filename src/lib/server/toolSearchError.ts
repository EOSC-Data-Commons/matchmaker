import {status} from "@grpc/grpc-js";

/**
 * Recognise a `SearchToolsByText` call that failed because the tool registry, not the coordinator,
 * did not answer.
 *
 * req-packager answers every failed registry request in `search_tools_by_text` with NOT_FOUND and
 * the message "not find tool, search_tools_by_text, <error>". A search without matches is an OK
 * response with an empty list, so this NOT_FOUND always means the registry could not be reached or
 * sent something other than a tool list. Keep this in sync with req-packager's `ToolService`.
 */
export interface RegistryFailure {
    /** The request the coordinator sent to the registry, when its error names it. */
    url: string | null;
}

export function toolRegistryFailure(err: unknown): RegistryFailure | null {
    const e = err as { code?: unknown; details?: unknown; message?: unknown } | null;
    if (e?.code !== status.NOT_FOUND) return null;

    const details =
        typeof e.details === "string" ? e.details : typeof e.message === "string" ? e.message : "";
    if (!details.includes("search_tools_by_text")) return null;

    return {url: requestUrlIn(details)};
}

/**
 * reqwest ends its errors with "for url (<url>)". A connection failure always carries it; a body
 * that does not parse carries it only in older req-packager builds, which decoded with reqwest
 * rather than serde.
 */
function requestUrlIn(details: string): string | null {
    const match = /for url \((.+)\)\s*$/.exec(details);
    if (!match) return null;

    // `?` and `#` arrive still percent-encoded: tonic encodes them in the status message and
    // grpc-js decodes it with `decodeURI`, which leaves reserved characters alone. See
    // launchError.ts for the full story.
    const raw = match[1].replace(/%3F/g, "?").replace(/%23/g, "#");
    try {
        const url = new URL(raw);
        return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
    } catch {
        return null;
    }
}
