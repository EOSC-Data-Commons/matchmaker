// This file serve the purpose to hide the grpc calls in a wrapped typed function for frontend to call

import { UserInfo } from "@/hooks/useAuth";
import {DatasetFilesQuery, DispatchResult, FileMeta, TaskId, ToolConfig, TypedValue, TypLaunchToolRequest} from "../types/dataplayerTypes";
import {ServerError} from "./api";

/**
 * Tools suggested for a dataset, which the coordinator matches against the dataset's description.
 * The description is the one the search page left for the Data Player (`datasetCache.ts`).
 */
export async function matchToolsByDescription(
    description: string,
    signal?: AbortSignal,
): Promise<Record<string, ToolConfig>> {
    const res = await fetch(`/api/coordinator/tool/match_ai`, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            "Accept": "application/json",
        },
        body: JSON.stringify({description}),
        signal,
    });

    if (!res.ok) {
        // A 5xx is the coordinator failing, as for the file listing.
        if (res.status >= 500) throw new ServerError(res.status);
        if (res.status === 429) {
            throw new Error("Too many tool suggestion requests. Please wait a minute and try again.");
        }
        throw new Error(`The request was rejected (${res.status} ${res.statusText}).`);
    }

    const tools: Record<string, ToolConfig> = await res.json();
    return tools;
}

/** The file listing plus where it came from (filedb vs datahugger). */
export interface FilesByDataset {
    files: FileMeta[];
    source: string | null;
}

export async function fetchFilesMetaByDatasetHandle(query: DatasetFilesQuery): Promise<FilesByDataset> {
    const params = new URLSearchParams();
    if (query.datasetUrl) {
        params.set("handle", query.datasetUrl);
    }
    if (query.recordId) {
        params.set("recordId", query.recordId);
    }
    if (query.harvestUrl) {
        params.set("harvestUrl", query.harvestUrl);
    }
    const res = await fetch(`/api/coordinator/files?${params}`);

    if (!res.ok) {
        // A 5xx is the coordinator or the repository failing, which analytics
        // files as `server`. "Failed to fetch" wording is kept for the browser's
        // own network errors, so a bad status does not get counted as one.
        if (res.status >= 500) throw new ServerError(res.status);
        throw new Error(`File listing rejected for dataset handle: ${res.status} ${res.statusText}`);
    }

    const {files, source}: {files: FileMeta[]; source: string | null} = await res.json();
    return {files, source};
}

/** A preview request the proxy will reject, carrying the status so the UI can
 *  tell "we cannot preview this" apart from "your signed link has expired". */
export class PreviewError extends Error {
    constructor(readonly status: number, message: string) {
        super(message);
        this.name = "PreviewError";
    }
}

/** The parts of a FileMeta the preview proxy needs. */
export type PreviewTarget = Pick<FileMeta, "downloadUrl" | "previewSig">;

/**
 * Same-origin proxy URL for previewing a remote datafile (used by <img>/<iframe> src).
 * `previewSig` is the server's authorisation for this exact URL; without it the
 * proxy refuses to fetch anything.
 */
export function filePreviewUrl(file: PreviewTarget, mode: "text" | "binary" = "binary"): string {
    const params = new URLSearchParams({
        mode,
        url: file.downloadUrl ?? "",
        sig: file.previewSig ?? "",
    });
    return `/api/coordinator/file-preview?${params}`;
}

/** Fetch the first chunk of a text/CSV file as a string, flagging if it was truncated. */
export async function fetchTextPreview(file: PreviewTarget): Promise<{ text: string; truncated: boolean }> {
    const res = await fetch(filePreviewUrl(file, "text"));
    if (!res.ok) {
        throw new PreviewError(res.status, `Failed to fetch preview: ${res.status} ${res.statusText}`);
    }
    const text = await res.text();
    const truncated = res.headers.get("X-Preview-Truncated") === "1";
    return {text, truncated};
}

export async function getToolById(toolId: string): Promise<ToolConfig> {
    const res = await fetch(`/api/coordinator/tool/get/${toolId}`);

    if (!res.ok) {
        throw new Error(`Failed to get tool: ${res.status} ${res.statusText}`)
    }

    const config: ToolConfig = await res.json();
    return config;
}

/** Thrown when the coordinator reached out to the tool registry but got no usable answer.
 *  `url` is the request the coordinator sent, when the server could tell, so the UI can
 *  offer it as a link to the registry's own response. */
export class ToolRegistryUnavailableError extends Error {
    constructor(public readonly url: string | null) {
        super("The tool registry did not answer this search. Please try again in a moment.");
        this.name = "ToolRegistryUnavailableError";
    }
}

/** The JSON error body of a failed coordinator call. Read once: a response body can only be consumed once. */
interface CoordinatorErrorBody {
    detail: string;
    /** Set by the tool search route when the registry, not the coordinator, failed. */
    registryFailed: boolean;
    registryUrl: string | null;
}

async function readErrorBody(res: Response): Promise<CoordinatorErrorBody> {
    try {
        const body = await res.json();
        return {
            detail: typeof body?.error === "string" ? body.error : "",
            registryFailed: body?.registryFailed === true,
            registryUrl: typeof body?.registryUrl === "string" ? body.registryUrl : null,
        };
    } catch {
        // non-JSON body (e.g. proxy "Proxy error" text); the caller falls back to the status
        return {detail: "", registryFailed: false, registryUrl: null};
    }
}

/**
 * Turn a coordinator/tool-registry failure into a message we can show a user.
 * The server relays the raw gRPC error in the JSON body (e.g. "1 CANCELLED: Call
 * cancelled" when the upstream tool-registry service crashes mid-request), which
 * is meaningless to an end user — so map the known cases to plain language.
 */
function coordinatorErrorMessage(res: Response, detail: string, fallback: string): string {
    const lower = detail.toLowerCase();
    if (res.status === 502 || res.status === 503 || res.status === 504 ||
        lower.includes("cancelled") || lower.includes("unavailable")) {
        return "The tool registry service is currently unavailable. Please try again in a moment.";
    }
    // Catch-all for raw gRPC/backend internals — "5 NOT_FOUND: ..." and the like.
    // These leak implementation details and are meaningless to users, so never
    // surface them verbatim regardless of the exact error shape.
    if (res.status >= 500 ||
        lower.includes("not_found") || lower.includes("not found") ||
        lower.includes("error decoding") ||
        /\b\d+\s+[a-z_]+:/i.test(detail)) {
        return "No tools matched — try a different search term.";
    }
    if (detail) {
        return `${fallback}: ${detail}`;
    }
    return `${fallback} (${res.status} ${res.statusText})`;
}

export async function searchToolsByText(text: string): Promise<Record<string, ToolConfig>> {
    const res = await fetch(`/api/coordinator/tool/search?q=${encodeURIComponent(text)}`);
    if (!res.ok) {
        const body = await readErrorBody(res);
        if (body.registryFailed) {
            throw new ToolRegistryUnavailableError(body.registryUrl);
        }
        throw new Error(coordinatorErrorMessage(res, body.detail, "Failed to search tools"));
    }

    const tools: Record<string, ToolConfig> = await res.json();
    return tools;
}

export async function startLaunchTask(
    userInfo: UserInfo,
    toolId: string,
    datasetUrl: string,
    datasetTitle: string,
    slotMapping: Record<string, TypedValue>,
    files: Record<string, FileMeta>,
): Promise<LaunchTaskResult> {
    const payload: TypLaunchToolRequest = {
        userInfo,
        toolId,
        datasetUrl,
        datasetTitle,
        slotMapping,
        files,
    };
    const res = await fetch("/api/coordinator/start-task", {
        method: "POST",
        headers: {"Content-Type": "application/json"},
        body: JSON.stringify(payload),
    });

    if (!res.ok) {
        // The server sends the reason, and for a launch the dispatcher rejected also the
        // RO-Crate it was sent, so the user can see why and download what was submitted.
        let reason = "";
        let rocrate: string | null = null;
        try {
            const body = await res.json();
            if (typeof body?.error === "string") reason = body.error.trim();
            if (body?.rocrate && typeof body.rocrate === "object") {
                // Indented: the download exists to be read.
                rocrate = JSON.stringify(body.rocrate, null, 2);
            }
        } catch {
            // non-JSON error body (e.g. a proxy error page); fall back to the status
        }
        throw new LaunchTaskError(
            `Failed to start task: ${reason || `${res.status} ${res.statusText}`.trim()}`,
            rocrate,
        );
    }

    const body: {taskId: TaskId; rocrate?: unknown} = await res.json();
    const rocrate =
        body?.rocrate && typeof body.rocrate === "object"
            ? JSON.stringify(body.rocrate, null, 2)
            : null;
    return {taskId: body.taskId, rocrate};
}

/** The outcome of a successful launch: the task id to poll, plus the RO-Crate
 *  the dispatcher was sent (as indented JSON) when one was returned. */
export interface LaunchTaskResult {
    taskId: TaskId;
    rocrate: string | null;
}

// Error for a launch that failed, either because the coordinator could not start the
// task or because the dispatcher ended it in EXCEPTION or DROPPED. Carries the RO-Crate
// the dispatcher was sent (as indented JSON) when there was one.
export class LaunchTaskError extends Error {
    constructor(message: string, public readonly rocrate: string | null = null) {
        super(message);
        this.name = "LaunchTaskError";
    }
}

export function taskStatusAsEventSource(taskId: TaskId): EventSource {
    const sse = new EventSource(`/api/coordinator/task-status/${taskId}`);
    return sse;
}

export async function getDispatchResultById(taskId: TaskId): Promise<DispatchResult> {
    const res = await fetch(`/api/coordinator/tasks-result/${taskId}`, {
        method: "GET",
    });

    if (!res.ok) {
        throw new Error(`Failed to dispatch: ${res.status} ${res.statusText}`)
    }

    const dispatchResult: DispatchResult = {url: await res.text()};
    return dispatchResult;
}
