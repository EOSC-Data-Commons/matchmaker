import {describe, expect, it} from "vitest";

import {ROCRATE_MARKER, splitLaunchError} from "./launchError";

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

// What `@grpc/grpc-js` hands the server as a ServiceError: it decodes the header with decodeURI
// and repeats the text in `message` behind the status code.
const overTheWire = (statusMessage: string) => {
    const details = decodeURI(tonicEncode(statusMessage));
    return Object.assign(new Error(`13 INTERNAL: ${details}`), {code: 13, details});
};

// Shaped like req-packager's `launch_error_to_status`: reason, marker, compact crate JSON.
const failedLaunch = (reason: string, crate: object) =>
    overTheWire(`${reason}\n\n${ROCRATE_MARKER}\n${JSON.stringify(crate)}`);

const REASON = "dispatcher rejected the launch request: HTTP status client error (422 Unprocessable Entity)";
const CRATE = {
    "@context": "https://w3id.org/ro/crate/1.1/context",
    "@graph": [
        {"@id": "#author-dispatcher", "@type": "Person"},
        {"@id": "https://doi.org/10.5281/zenodo.1?version=2", "name": "Bodenproben, 50 % Sättigung"},
        {"@id": "https://zenodo.org/records/1/files/my%20data.csv", "@type": "File"},
    ],
};

describe("splitLaunchError", () => {
    it("separates the reason from the crate and restores the crate exactly", () => {
        expect(splitLaunchError(failedLaunch(REASON, CRATE))).toEqual({message: REASON, rocrate: CRATE});
    });

    it("reports the reason without the gRPC status prefix", () => {
        const {message} = splitLaunchError(failedLaunch(REASON, CRATE));
        expect(message).not.toMatch(/INTERNAL/);
    });

    it("passes an error without a crate through unchanged", () => {
        const err = overTheWire("tool not found: abc");
        expect(splitLaunchError(err)).toEqual({message: "tool not found: abc", rocrate: null});
    });

    it("falls back to the message of an error that is not from gRPC", () => {
        expect(splitLaunchError(new Error("Unsupported TypedValue"))).toEqual({
            message: "Unsupported TypedValue",
            rocrate: null,
        });
        expect(splitLaunchError("boom")).toEqual({message: "boom", rocrate: null});
    });

    it("leaves out a crate that does not parse, but keeps the reason", () => {
        const err = overTheWire(`${REASON}\n\n${ROCRATE_MARKER}\n{"@graph": [`);
        expect(splitLaunchError(err)).toEqual({message: REASON, rocrate: null});
    });

    it("leaves out a crate that is not a JSON object", () => {
        const err = overTheWire(`${REASON}\n\n${ROCRATE_MARKER}\n["not", "a", "crate"]`);
        expect(splitLaunchError(err).rocrate).toBeNull();
    });

    // Known limitation, documented in launchError.ts: after decodeURI a literal "%23" in the crate
    // looks exactly like an encoded "#". Fixing it needs req-packager to send the crate elsewhere.
    it("turns a literal %23 in the crate into # (known limitation)", () => {
        const crate = {"@graph": [{"@id": "https://example.org/files/run%231.csv"}]};
        expect(splitLaunchError(failedLaunch(REASON, crate)).rocrate).toEqual({
            "@graph": [{"@id": "https://example.org/files/run#1.csv"}],
        });
    });
});
