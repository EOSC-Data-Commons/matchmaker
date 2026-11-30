import {describe, expect, it} from "vitest";
import {status} from "@grpc/grpc-js";

import {toolRegistryFailure} from "./toolSearchError";

// tonic (req-packager's gRPC server) percent-encodes the status message with this set: controls,
// non-ASCII bytes, and ` "#%<>`?{}`. See `ENCODING_SET` in tonic's status.rs (0.14).
const TONIC_ENCODED = new Set([..." \"#%<>`?{}"].map(c => c.charCodeAt(0)));
const tonicEncode = (text: string): string =>
    [...new TextEncoder().encode(text)]
        .map(b =>
            b < 0x20 || b === 0x7f || b >= 0x80 || TONIC_ENCODED.has(b)
                ? `%${b.toString(16).toUpperCase().padStart(2, "0")}`
                : String.fromCharCode(b),
        )
        .join("");

// What `@grpc/grpc-js` hands the server as a ServiceError.
const overTheWire = (code: number, statusMessage: string) => {
    const details = decodeURI(tonicEncode(statusMessage));
    return Object.assign(new Error(`${code} ${status[code]}: ${details}`), {code, details});
};

const REGISTRY = "https://tool-registry-api.eosc-data-commons.dansdemo.nl/api/v1";
// Shaped like req-packager's `ToolService::search_tools_by_text` error.
const searchFailed = (error: string) =>
    overTheWire(status.NOT_FOUND, `not find tool, search_tools_by_text, ${error}`);

describe("toolRegistryFailure", () => {
    it("recognises an unreachable registry and returns the request the coordinator sent", () => {
        const url = `${REGISTRY}/tools/search?q=fasta&limit=6`;
        const err = searchFailed(`error sending request for url (${url})`);
        expect(toolRegistryFailure(err)).toEqual({url});
    });

    it("keeps percent-encoded characters of the query as they were sent", () => {
        const url = `${REGISTRY}/tools/search?q=single%20cell&limit=6`;
        const err = searchFailed(`error decoding response body for url (${url})`);
        expect(toolRegistryFailure(err)).toEqual({url});
    });

    it("recognises a registry answer that is not a tool list, even without a URL", () => {
        const err = searchFailed("invalid type: map, expected a sequence at line 1 column 0");
        expect(toolRegistryFailure(err)).toEqual({url: null});
    });

    it("offers no link for a URL that is not http or https", () => {
        const err = searchFailed("error sending request for url (file:///etc/passwd)");
        expect(toolRegistryFailure(err)).toEqual({url: null});
    });

    it("ignores NOT_FOUND from other coordinator calls", () => {
        const err = overTheWire(status.NOT_FOUND, "not find tool, get_tool, abc");
        expect(toolRegistryFailure(err)).toBeNull();
    });

    it("leaves an unreachable coordinator to the generic status mapping", () => {
        const err = overTheWire(status.UNAVAILABLE, "No connection established");
        expect(toolRegistryFailure(err)).toBeNull();
    });

    it("ignores errors that are not from gRPC", () => {
        expect(toolRegistryFailure(new Error("search_tools_by_text"))).toBeNull();
        expect(toolRegistryFailure(null)).toBeNull();
    });
});
