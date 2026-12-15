import {describe, it, expect, vi, beforeEach, afterEach} from "vitest";
import {render, screen} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {MonitoringStep} from "./MonitoringStep";
import type {ToolConfig} from "@/types/dataplayerTypes";

type Paq = Array<Array<string | number | boolean>>;
const paq = () => window._paq as unknown as Paq;

beforeEach(() => {
    window._paq = [];
    vi.spyOn(window, "open").mockImplementation(() => null);
});
afterEach(() => {
    vi.restoreAllMocks();
    delete (window as Partial<Window>)._paq;
});

describe("MonitoringStep environment", () => {
    const card = (status: "READY" | "RUNNING", url: string | null) => render(
        <MonitoringStep
            statusType={status}
            statusMessage="Status"
            datasetTitle="A dataset"
            datasetRef="10.5281/zenodo.123"
            selectedToolId="tool-1"
            toolConfig={{name: "OCR Test DaSch"} as ToolConfig}
            taskId="task-1"
            taskResult={url === null ? null : {url}}
            onStartOver={() => {}}
        />,
    );

    it("names the host the launched tool runs on once it is ready", () => {
        card("READY", "https://usegalaxy.eu/workflow_landings/d8c78046?public=true");

        expect(screen.getByText("Environment")).toBeInTheDocument();
        expect(screen.getByText("usegalaxy.eu")).toBeInTheDocument();
        expect(screen.queryByText(/placeholder/i)).not.toBeInTheDocument();
    });

    it("shows no environment while the tool is still being set up", () => {
        card("RUNNING", null);

        expect(screen.getByText("OCR Test DaSch")).toBeInTheDocument();
        expect(screen.queryByText("Environment")).not.toBeInTheDocument();
        expect(screen.queryByText(/placeholder/i)).not.toBeInTheDocument();
    });

    it("shows no environment when the tool link is not a URL", () => {
        card("READY", "not a url");

        expect(screen.queryByText("Environment")).not.toBeInTheDocument();
    });
});

describe("MonitoringStep analytics", () => {
    it("names the opened tool together with the dataset it was launched on", async () => {
        render(
            <MonitoringStep
                statusType="READY"
                statusMessage="Done"
                datasetTitle="A dataset"
                datasetRef="10.5281/zenodo.123"
                selectedToolId="tool-1"
                toolConfig={{name: "Jupyter"} as ToolConfig}
                taskId="task-1"
                taskResult={{url: "https://vre.example/run/1"}}
                onStartOver={() => {}}
            />,
        );

        await userEvent.click(screen.getByRole("button", {name: /open the tool/i}));

        expect(paq().filter(c => c[0] === "trackEvent")).toEqual([
            ["trackEvent", "Data Player", "tool_opened", "Jupyter:10.5281/zenodo.123"],
        ]);
        expect(paq()).toContainEqual(["trackLink", "https://vre.example/run/1", "link"]);
        expect(window.open).toHaveBeenCalledWith("https://vre.example/run/1", "_blank", "noopener,noreferrer");
    });

    describe("RO-Crate download", () => {
        beforeEach(() => {
            // jsdom has no object URLs and cannot follow a download link.
            URL.createObjectURL = vi.fn(() => "blob:crate");
            URL.revokeObjectURL = vi.fn();
            vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
        });

        const downloads = () => paq().filter(c => c[2] === "rocrate_downloaded");

        it("names a download after a successful launch as such, with the tool", async () => {
            render(
                <MonitoringStep
                    statusType="READY"
                    statusMessage="Done"
                    datasetTitle="A dataset"
                    datasetRef="10.5281/zenodo.123"
                    selectedToolId="tool-1"
                    toolConfig={{name: "Jupyter"} as ToolConfig}
                    taskId="task-1"
                    taskResult={{url: "https://vre.example/run/1"}}
                    rocrate='{"@graph": []}'
                    onStartOver={() => {}}
                />,
            );

            await userEvent.click(screen.getByRole("button", {name: /download ro-crate/i}));

            expect(downloads()).toEqual([["trackEvent", "Data Player", "rocrate_downloaded", "succeeded:Jupyter"]]);
            expect(HTMLAnchorElement.prototype.click).toHaveBeenCalled();
        });

        it("names a download after a failed launch as such, with the tool", async () => {
            render(
                <MonitoringStep
                    statusType="EXCEPTION"
                    statusMessage="Task failed with state: EXCEPTION"
                    datasetTitle="A dataset"
                    datasetRef="10.5281/zenodo.123"
                    selectedToolId="tool-1"
                    toolConfig={{name: "Jupyter"} as ToolConfig}
                    taskId="task-1"
                    taskResult={null}
                    rocrate='{"@graph": []}'
                    onStartOver={() => {}}
                />,
            );

            await userEvent.click(screen.getByRole("button", {name: /download ro-crate/i}));

            expect(downloads()).toEqual([["trackEvent", "Data Player", "rocrate_downloaded", "failed:Jupyter"]]);
        });
    });
});
