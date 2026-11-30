import {describe, expect, it} from "vitest";
import {http, HttpResponse} from "msw";
import {server} from "@/test/msw/server";

import {LaunchTaskError, startLaunchTask} from "./coordinatorApi";
import type {UserInfo} from "@/types/user.ts";

const USER = {sub: "u1", email: "user@example.org"} as UserInfo;
const launch = () => startLaunchTask(USER, "tool-1", "https://doi.org/10.1234/x", "A dataset", {}, {});

const launchError = async (): Promise<LaunchTaskError> => {
    const err = await launch().then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(LaunchTaskError);
    return err as LaunchTaskError;
};

describe("startLaunchTask", () => {
    it("returns the task id of a started task", async () => {
        server.use(http.post("/api/coordinator/start-task", () => HttpResponse.json("task-42")));
        await expect(launch()).resolves.toBe("task-42");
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
