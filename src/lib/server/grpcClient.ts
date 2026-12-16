/**
 * gRPC client — TypeScript port of the Rust implementation.
 *
 * Prerequisites — run once to generate types from your .proto:
 *
 *   npm run generate:proto
 *
 * Install deps (the script fetches grpc-tools, for its bundled protoc, with npx):
 *   npm install @grpc/grpc-js
 *   npm install -D ts-proto typescript
 */

import * as grpc from "@grpc/grpc-js";

// These are all generated from your .proto by ts-proto
import {
    BrowseDatasetByUrlRequest,
    BrowseDatasetResponse,
    DataplayerServiceClient,
    DatasetServiceClient,
    FileEntry,
    LaunchToolRequest,
    Slot,
    ToolServiceClient,
    TypedValue as GrpcTypedValue,
    ToolMeta_ToolKind,
    DatasetHandle,
    UserInfo as GrpcUserInfo,
} from "./generated/coordinator";

// re-export so it can be access from server.rs
export {
    GetArtifactRequest,
    GetToolRequest,
    MonitorStateRequest,
    MonitorStateResponse,
    SearchToolsByTextRequest,
    MatchToolsByDescriptionRequest,
    ToolState_State,
} from "./generated/coordinator";

import type {DatasetFilesQuery, FileMeta, InputParameterTyp, ToolSlot, TypedValue, ToolTyp} from "../../types/dataplayerTypes.ts";
import {isLoopbackGrpcTarget} from "./llmToken";
import { UserInfo } from "@/hooks/useAuth.ts";

/**
 * Map a gRPC error onto the HTTP status the coordinator proxy should return, so
 * the FE/BE contract is driven by status code rather than string-matching the
 * message. Upstream faults (e.g. the tool-registry `rp` service crashing, which
 * surfaces as CANCELLED/UNAVAILABLE) become 5xx the client can treat as retryable,
 * while caller mistakes (INVALID_ARGUMENT, NOT_FOUND) become 4xx.
 */
export function grpcErrorToHttpStatus(err: grpc.ServiceError): number {
    switch (err.code) {
        case grpc.status.INVALID_ARGUMENT:
        case grpc.status.FAILED_PRECONDITION:
        case grpc.status.OUT_OF_RANGE:
            return 400;
        case grpc.status.UNAUTHENTICATED:
            return 401;
        case grpc.status.PERMISSION_DENIED:
            return 403;
        case grpc.status.NOT_FOUND:
            return 404;
        case grpc.status.ALREADY_EXISTS:
        case grpc.status.ABORTED:
            return 409;
        case grpc.status.RESOURCE_EXHAUSTED:
            return 429;
        case grpc.status.UNIMPLEMENTED:
            return 501;
        case grpc.status.UNAVAILABLE:
        case grpc.status.CANCELLED:
            return 503;
        case grpc.status.DEADLINE_EXCEEDED:
            return 504;
        default:
            // INTERNAL, UNKNOWN, DATA_LOSS, and anything unmapped
            return 500;
    }
}

/** Hosted coordinator, reachable over the public internet with TLS. */
const CLOUD_GRPC_TARGET = "grpc.eosc-coordinator.ethz.ch:443";
/** Coordinator running next to us in local dev — see req-packager's tonic server. */
const LOCAL_GRPC_TARGET = "0.0.0.0:50051";

// Single source of truth for where the coordinator lives. GRPC_TARGET wins when
// set; otherwise local dev talks to a locally running coordinator and everything
// else falls back to the cloud one.
export const GRPC_TARGET =
    process.env.GRPC_TARGET ??
    (process.env.NODE_ENV === "production" ? CLOUD_GRPC_TARGET : LOCAL_GRPC_TARGET);

// NOTE: creds with CA, mTLS
// const CA_PAM = "/home/jyu/EOSC/dev-environment/ca.pem";
// const caCert = fs.readFileSync(CA_PAM);
// const creds_with_ca = grpc.credentials.createSsl(caCert);

// TLS for the public coordinator; plaintext when it sits in the same private
// network as the matchmaker (local dev, or both behind the same VPC).
const channel: grpc.ChannelCredentials =
    GRPC_TARGET === CLOUD_GRPC_TARGET
        ? grpc.credentials.createSsl()
        : grpc.credentials.createInsecure();

/**
 * Whether the channel to the Coordinator may carry the user's LLM token: TLS, or a plaintext channel
 * that stays on this machine. A plaintext channel to another host, even inside a private network,
 * does not get it, and tool matching then runs without it (see `src/lib/server/llmToken.ts`).
 */
export const COORDINATOR_CHANNEL_CONFIDENTIAL =
    GRPC_TARGET === CLOUD_GRPC_TARGET || isLoopbackGrpcTarget(GRPC_TARGET);

if (!COORDINATOR_CHANNEL_CONFIDENTIAL) {
    console.warn(`The Coordinator at ${GRPC_TARGET} is reached without TLS: per-user LLM tokens will not be sent to it`);
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------
export function mapToolKindToTyp(kind: ToolMeta_ToolKind): ToolTyp {
    switch (kind) {
        case ToolMeta_ToolKind.DatasetOnly:
            return "DatasetOnly";

        case ToolMeta_ToolKind.SlotsOnly:
            return "SlotsOnly";

        case ToolMeta_ToolKind.FilesOnly:
            return "FilesOnly";

        case ToolMeta_ToolKind.SlotsAndFiles:
            return "FilesAndSlots";
    }

    return "DatasetOnly"
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Decimal byte formatter — mirrors Rust `humansize::DECIMAL`. */
function formatBytes(bytes: number): string {
    if (bytes === 0) return "0 B";
    const units = ["B", "KB", "MB", "GB", "TB"];
    const i = Math.min(Math.floor(Math.log10(bytes) / 3), units.length - 1);
    const value = bytes / Math.pow(1000, i);
    return `${Number.isInteger(value) ? value : value.toFixed(1)} ${units[i]}`;
}

// function slotToGrpcSlot(slot: ToolSlot): Slot {
//     return {
//         id: slot.id,
//         typ: slot.typ,
//         name: slot.name,
//     };
// }

export function GrpcSlotToSlot(slot: Slot): ToolSlot {
    let typ: InputParameterTyp = "Unknown";
    if (slot.typ === "number") {
        typ = "Number";
    }
    if (slot.typ === "file" || slot.typ === "data_input") {
        typ = "File";
    }
    if (slot.typ === "flag") {
        typ = "Flag";
    }
    if (slot.typ === "string") {
        typ = "Text";
    }
    return {
        id: slot.id,
        typ: typ,
        name: slot.name,
        isOptional: slot.isOptional,
    };
}

/** mirrors Rust `impl From<grpc::FileEntry> for FileMeta` */
function fileEntryToFileMeta(entry: FileEntry): FileMeta {
    return {
        downloadUrl: entry.downloadUrl ?? undefined,
        dataPath: entry.path,
        filename: entry.path,
        size: entry.sizeBytes > 0 ? formatBytes(entry.sizeBytes) : "",
        hash: entry.checksum ?? null,
        hash_type: entry.checksumType ?? "",
        isDir: entry.isDir,
        mimetype: entry.mimeType ?? undefined,
    };
}

/** mirrors Rust `impl From<FileMeta> for grpc::FileEntry` */
// XXX: not well done on converting, same for the reverse convert above.
export function fileMetaToFileEntry(meta: FileMeta): FileEntry {
    return {
        downloadUrl: meta.downloadUrl ?? undefined,
        path: meta.dataPath,
        sizeBytes: 0, // FIXME: same as Rust — original size lost after display conversion
        isDir: meta.isDir,
        mimeType: meta.mimetype ?? undefined,
        checksum: undefined,
        modifiedAt: undefined,
    };
}

function isFileMeta(value: unknown): value is FileMeta {
    return (
        typeof value === "object" &&
        value !== null &&
        "dataPath" in value &&
        "filename" in value
    );
}

export function valueToGrpcValue(value: TypedValue): GrpcTypedValue {
    if (typeof value === "string") {
        return {
            stringValue: value,
        };
    }

    if (typeof value === "number") {
        return {
            numberValue: value,
        };
    }

    if (typeof value === "boolean") {
        return {
            boolValue: value,
        };
    }

    if (isFileMeta(value)) {
        return {
            file: fileMetaToFileEntry(value),
        };
    }

    throw new Error(`Unsupported TypedValue: ${value}, with type: ${typeof value}`);
}

// client as a singleton for long-live HTTP/2 
// FIXME: all users share same TCP connection, security no safe, do per user mapping singleton.
// On the server side the validation happens for every rpc.
let db_client: DatasetServiceClient | null = null;

export function getDatasetClient() {
    if (!db_client) {
        db_client = new DatasetServiceClient(
            GRPC_TARGET,
            channel,
        );
    }
    return db_client;
}

process.on("SIGINT", () => {
    console.log("SIGINT received: closing gRPC client...");
    // closes HTTP/2 channel to avoid resource leaking
    db_client?.close();
    process.exit();
});

process.on("SIGTERM", () => {
    console.log("SIGTERM received: closing gRPC client...");
    db_client?.close();
    process.exit();
});

function makeAuthMetadata(token: string): grpc.Metadata {
    const metadata = new grpc.Metadata();
    metadata.set("authorization", `Bearer ${token}`);
    return metadata;
}

// TODO: this is yet a blocking call that collect all files.
// It need to be lazily spit out files and pop in the browser page.
// this one goes to datahugger to get file metadata, it will merge into filemetrix requset
// to let it routing the data source.
export async function fetchDatasetFilesFromDatahuggerByUrl(
    query: DatasetFilesQuery,
    token: string,
): Promise<{ files: FileMeta[]; source: string | null }> {
    const metadata = makeAuthMetadata(token);

    // XXX: in-efficient, create client as singlton
    const client = getDatasetClient();

    const request: BrowseDatasetByUrlRequest = {
        url: query.datasetUrl ?? "",
        recordIdentifier: query.recordId ?? undefined,
        harvestUrl: query.harvestUrl ?? undefined,
    };

    return new Promise((resolve, reject) => {
        const call = client.browseDatasetByUrl(request, metadata);
        const files: FileMeta[] = [];
        // Where the listing came from (filedb vs datahugger), reported in the
        // dataset's `source` tag at the start of the stream.
        let source: string | null = null;

        call.on("data", (resp: BrowseDatasetResponse) => {
            if (resp.fileEntry) {
                files.push(fileEntryToFileMeta(resp.fileEntry));
                return;
            }

            if (resp.datasetInfo) {
                source = resp.datasetInfo.tags?.source ?? null;
                return;
            }

            if (resp.progress) {
                return;
            }

            if (resp.complete) {
                return;
            }

            if (resp.error) {
                console.error("browse error:", resp.error);
                return;
            }
        });

        call.on("end", () => {
            resolve({files, source});
        });

        call.on("error", (err: grpc.ServiceError) => {
            reject(err);
        });
    });
}

// data player service
// TODO: string as id is not a good type, use TaskId and ToolId to distinguish them can be more clear.
export async function launchTool(
    userInfo: UserInfo,
    toolId: string,
    datasetUrl: string,
    datasetTitle: string,
    slotMapping: Record<string, TypedValue>,
    files: Record<string, FileEntry>,
    apikeys: Record<string, string>,
    token: string,
): Promise<{ handlerId: string; rocrate: string | null }> {
    const metadata = makeAuthMetadata(token);

    // XXX: if I deploy the grpc server with client in the same NAT, I can use insecure channel, but if goes to ethz deployment, should not.
    // Should use SSL for msg over wire.
    const client = new DataplayerServiceClient(
        GRPC_TARGET,
        channel,
    );

    const msgSlotsMapping: Record<string, GrpcTypedValue> = {};
    for (const k in slotMapping) {
        msgSlotsMapping[k] = valueToGrpcValue(slotMapping[k]);
    }

    const hdataset: DatasetHandle = {
        url: datasetUrl,
        title: datasetTitle,
        description: "", // XXX: (jyu) not yet passing the description from search result to dataplayer
    };
    // Map the frontend UserInfo to the gRPC shape explicitly: the proto uses
    // `preferredUsername` while the frontend type uses `preferred_username`, so
    // passing the object through would silently drop that field on the wire.
    const requestUser: GrpcUserInfo = {
        sub: userInfo.sub,
        email: userInfo.email,
        name: userInfo.name,
        preferredUsername: userInfo.preferred_username,
    };
    const request: LaunchToolRequest = {
        userInfo: requestUser,
        toolId,
        dataset: hdataset,
        slotsMapping: msgSlotsMapping,
        files,
        apiKeys: apikeys,
    };

    return new Promise((resolve, reject) => {
        client.launchTool(request, metadata, (error, response) => {
            if (error) {
                // TODO: more detail log needed
                reject(error);
                return;
            }

            resolve({
                handlerId: response.handlerId,
                rocrate: response.rocrate ?? null,
            });
        });
    });
}

let player_client: DataplayerServiceClient | null = null;

export function getDataplayerClient() {
    if (!player_client) {
        player_client = new DataplayerServiceClient(
            GRPC_TARGET,
            channel,
        );
    }
    return player_client;
}

let toolsrc_client: ToolServiceClient | null = null;

export function getToolSrcClient() {
    if (!toolsrc_client) {
        toolsrc_client = new ToolServiceClient(
            GRPC_TARGET,
            channel,
        );
    }
    return toolsrc_client;
}
