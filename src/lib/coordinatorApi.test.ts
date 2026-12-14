import {describe, expect, it} from "vitest";
import {http, HttpResponse} from "msw";
import {server} from "@/test/msw/server";

import {
    fetchFilesMetaByDatasetHandle,
    LaunchTaskError,
    searchToolsByText,
    startLaunchTask,
    ToolRegistryUnavailableError,
} from "./coordinatorApi";
import type {UserInfo} from "@/types/user.ts";
import type {DatasetFilesQuery} from "@/types/dataplayerTypes";

describe("searchToolsByText", () => {
    const searchFails = (body: unknown, status: number) =>
        server.use(http.get("/api/coordinator/tool/search", () =>
            typeof body === "string"
                ? new HttpResponse(body, {status})
                : HttpResponse.json(body, {status}),
        ));
    const searchError = () => searchToolsByText("fasta").then(() => null, (e: unknown) => e);

    it("offers the registry request when the registry did not answer", async () => {
        const url = "https://tool-registry-api.example.org/api/v1/tools/search?q=fasta&limit=6";
        searchFails({error: "5 NOT_FOUND: ...", registryFailed: true, registryUrl: url}, 502);

        const err = await searchError();
        expect(err).toBeInstanceOf(ToolRegistryUnavailableError);
        expect((err as ToolRegistryUnavailableError).url).toBe(url);
    });

    it("reports a registry failure without a link when the request is unknown", async () => {
        searchFails({error: "5 NOT_FOUND: ...", registryFailed: true, registryUrl: null}, 502);

        const err = await searchError();
        expect(err).toBeInstanceOf(ToolRegistryUnavailableError);
        expect((err as ToolRegistryUnavailableError).url).toBeNull();
    });

    it("reads the error body once, so a gRPC detail still maps to plain language", async () => {
        searchFails({error: "5 NOT_FOUND: not find tool, get_tool"}, 404);

        const err = await searchError();
        expect(err).not.toBeInstanceOf(ToolRegistryUnavailableError);
        expect((err as Error).message).toBe("No tools matched — try a different search term.");
    });

    it("keeps a plain detail from the server", async () => {
        searchFails({error: "query too long"}, 400);
        expect(((await searchError()) as Error).message).toBe("Failed to search tools: query too long");
    });

    it("calls an unreachable coordinator unavailable, without a registry link", async () => {
        searchFails("Proxy error", 503);

        const err = await searchError();
        expect(err).not.toBeInstanceOf(ToolRegistryUnavailableError);
        expect((err as Error).message).toBe(
            "The tool registry service is currently unavailable. Please try again in a moment.",
        );
    });
});

const USER = {sub: "u1", email: "user@example.org"} as UserInfo;
const launch = () => startLaunchTask(USER, "tool-1", "https://doi.org/10.1234/x", "A dataset", {}, {});

const launchError = async (): Promise<LaunchTaskError> => {
    const err = await launch().then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(LaunchTaskError);
    return err as LaunchTaskError;
};

describe("startLaunchTask", () => {
    it("returns the task id of a started task, with no crate when none was sent", async () => {
        server.use(http.post("/api/coordinator/start-task", () =>
            HttpResponse.json({taskId: "task-42", rocrate: null}),
        ));
        await expect(launch()).resolves.toEqual({taskId: "task-42", rocrate: null});
    });

    it("returns the RO-Crate the dispatcher was sent on a successful launch, indented", async () => {
        const crate = {"@graph": [{"@id": "#author-dispatcher"}]};
        server.use(http.post("/api/coordinator/start-task", () =>
            HttpResponse.json({taskId: "task-42", rocrate: crate}),
        ));
        await expect(launch()).resolves.toEqual({
            taskId: "task-42",
            rocrate: JSON.stringify(crate, null, 2),
        });
    });

    it("shows the dispatcher's reason and keeps the rejected RO-Crate, indented", async () => {
        const crate = {"@graph": [{"@id": "#author-dispatcher"}]};
        server.use(http.post("/api/coordinator/start-task", () =>
            HttpResponse.json({error: "dispatcher rejected the launch request", rocrate: crate}, {status: 500}),
        ));

        const err = await launchError();
        expect(err.message).toBe("Failed to start task: dispatcher rejected the launch request");
        expect(err.rocrate).toBe(JSON.stringify(crate, null, 2));
    });

    it("carries no crate when the server sent none", async () => {
        server.use(http.post("/api/coordinator/start-task", () =>
            HttpResponse.json({error: "tool not found: tool-1", rocrate: null}, {status: 500}),
        ));

        const err = await launchError();
        expect(err.message).toBe("Failed to start task: tool not found: tool-1");
        expect(err.rocrate).toBeNull();
    });

    it("falls back to the HTTP status for a body that is not JSON", async () => {
        server.use(http.post("/api/coordinator/start-task", () =>
            new HttpResponse("Proxy error", {status: 502, statusText: "Bad Gateway"}),
        ));

        const err = await launchError();
        expect(err.message).toBe("Failed to start task: 502 Bad Gateway");
        expect(err.rocrate).toBeNull();
    });
});

describe("fetchFilesMetaByDatasetHandle", () => {
    // The query string the files route received.
    const listFiles = async (query: DatasetFilesQuery): Promise<Record<string, string>> => {
        const seen: {params?: URLSearchParams} = {};
        server.use(http.get("/api/coordinator/files", ({request}) => {
            seen.params = new URL(request.url).searchParams;
            return HttpResponse.json({files: [], source: null});
        }));
        await fetchFilesMetaByDatasetHandle(query);
        return Object.fromEntries(seen.params ?? []);
    };

    it("sends the dataset URL whole, with the filedb record identifier and its harvest endpoint", async () => {
        // SwissUbase keys its files in filedb by a UUID, so without the pair they are not found.
        expect(await listFiles({
            datasetUrl: "https://doi.org/10.48573/rj5j-ep33",
            recordId: "3d0ddad2-4f12-4250-9c86-e9c231f98cf6",
            harvestUrl: "https://www.swissubase.ch/oai-pmh/v1/oai",
        })).toEqual({
            handle: "https://doi.org/10.48573/rj5j-ep33",
            recordId: "3d0ddad2-4f12-4250-9c86-e9c231f98cf6",
            harvestUrl: "https://www.swissubase.ch/oai-pmh/v1/oai",
        });
    });

    it("sends only the dataset URL when the search record had no record identifier", async () => {
        expect(await listFiles({datasetUrl: "https://doi.org/10.15468/1wruh4", recordId: null, harvestUrl: null}))
            .toEqual({handle: "https://doi.org/10.15468/1wruh4"});
    });

    it("returns the files together with where the coordinator listed them from", async () => {
        const file = {dataPath: "a.csv", filename: "a.csv", size: "1.0 KB", hash: null, hash_type: "", isDir: false};
        server.use(http.get("/api/coordinator/files", () => HttpResponse.json({files: [file], source: "filedb"})));

        await expect(fetchFilesMetaByDatasetHandle({datasetUrl: "https://doi.org/10.1/x", recordId: null, harvestUrl: null}))
            .resolves.toEqual({files: [file], source: "filedb"});
    });
});
