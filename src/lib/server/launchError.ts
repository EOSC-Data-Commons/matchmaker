/**
 * Split a failed `LaunchTool` call into the reason and the RO-Crate behind it.
 *
 * When a launch fails after req-packager built the RO-Crate for the dispatcher, it appends the
 * crate's JSON to the gRPC status message after this marker (`ROCRATE_MARKER` in req-packager's
 * `launch_error_to_status`; keep the two in sync). The start-task route sends the two parts back
 * separately, so the UI can show the reason and offer the crate as a download.
 */
export const ROCRATE_MARKER = "---RO-CRATE-BEGIN---";

export interface LaunchFailure {
    /** The reason the launch failed, without the crate. */
    message: string;
    /** The crate the dispatcher was sent, or null when there was none or it does not parse. */
    rocrate: Record<string, unknown> | null;
}

export function splitLaunchError(err: unknown): LaunchFailure {
    // A gRPC ServiceError keeps the server's text in `details`; its `message` repeats it behind
    // a "13 INTERNAL: " prefix that means nothing to a user.
    const details = (err as { details?: unknown } | null)?.details;
    const raw =
        typeof details === "string"
            ? details
            : err instanceof Error
                ? err.message
                : String(err);

    const idx = raw.indexOf(ROCRATE_MARKER);
    if (idx === -1) return {message: raw.trim(), rocrate: null};

    // tonic percent-encodes the `grpc-message` header and `@grpc/grpc-js` decodes it with
    // `decodeURI`, which leaves reserved characters encoded. Of tonic's encoding set that is `#`
    // and `?`, so restore them: every crate has fragment ids such as `"@id": "#author-dispatcher"`.
    // A crate that itself contained a literal `%23` or `%3F` (a file named `run#1.csv` in a
    // download URL) comes out as `#` or `?`, because after `decodeURI` the two cannot be told
    // apart. Fixing that needs req-packager to send the crate outside the status message.
    const json = raw
        .slice(idx + ROCRATE_MARKER.length)
        .trim()
        .replace(/%23/g, "#")
        .replace(/%3F/g, "?");

    let rocrate: Record<string, unknown> | null = null;
    try {
        const parsed: unknown = JSON.parse(json);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            rocrate = parsed as Record<string, unknown>;
        }
    } catch {
        // Not JSON: leave the crate out rather than offer a broken file for download.
    }

    return {message: raw.slice(0, idx).trim(), rocrate};
}
