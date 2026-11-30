import {describe, it, expect, vi} from "vitest";
import {render, screen} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {ToolSelectionStep} from "./ToolSelectionStep";
import type {ToolConfig} from "@/types/dataplayerTypes";

const renderStep = (overrides: Partial<Parameters<typeof ToolSelectionStep>[0]> = {}) =>
    render(
        <ToolSelectionStep
            toolSearchText=""
            setToolSearchText={() => {}}
            isToolsLoading={false}
            queryToolResults={{}}
            handleToolSelect={async () => {}}
            searchError={null}
            matchError={null}
            onRetryMatch={() => {}}
            {...overrides}
        />,
    );

describe("ToolSelectionStep", () => {
    it("shows the spinner instead of an empty list while the suggestions load", () => {
        renderStep({isToolsLoading: true});

        expect(screen.getByText(/Finding tools that match this dataset/)).toBeInTheDocument();
        expect(screen.queryByText("No tools found.")).not.toBeInTheDocument();
    });

    it("lists the suggested tools", () => {
        const tool: ToolConfig = {name: "Jupyter", description: "Notebooks", slots: [], typ: "DatasetOnly"};
        renderStep({queryToolResults: {t1: tool}});

        expect(screen.getByRole("button", {name: /Jupyter/})).toBeInTheDocument();
    });

    it("explains a failed suggestion request and offers to try again", async () => {
        const user = userEvent.setup();
        const onRetryMatch = vi.fn();
        renderStep({matchError: "Search index unavailable", onRetryMatch});

        expect(screen.getByText("Could not suggest tools for this dataset.")).toBeInTheDocument();
        expect(screen.getByText("Search index unavailable")).toBeInTheDocument();

        await user.click(screen.getByRole("button", {name: "Try again"}));
        expect(onRetryMatch).toHaveBeenCalledOnce();
    });
});
