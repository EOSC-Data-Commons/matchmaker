import {describe, expect, it} from "vitest";
import {DatasetLookupError, MAX_MATCH_TEXT_CHARS, datasetTextForMatching} from "./datasetLookup";

const SEARCH_API = "http://search.test";

/** A fetch that answers with `response` and records the URLs it was asked for. */
function fakeFetch(response: Response) {
    const urls: string[] = [];
    const impl = (async (input: RequestInfo | URL) => {
        urls.push(String(input));
        return response.clone();
    }) as typeof fetch;
    return {impl, urls};
}

describe("datasetTextForMatching", () => {
    it("asks the search backend for the dataset by its id", async () => {
        const {impl, urls} = fakeFetch(Response.json({description: "Soil data"}));

        await datasetTextForMatching(SEARCH_API, "https://doi.org/10.1/x?a=b&c", impl);

        expect(urls).toEqual([`${SEARCH_API}/dataset?id=${encodeURIComponent("https://doi.org/10.1/x?a=b&c")}`]);
    });

    it("returns the description as plain text", async () => {
        const {impl} = fakeFetch(Response.json({description: "<p>Soil   aggregate</p>\n<b>breakdown</b> &amp; more"}));

        expect(await datasetTextForMatching(SEARCH_API, "id", impl)).toBe("Soil aggregate breakdown & more");
    });

    it("caps long descriptions", async () => {
        const {impl} = fakeFetch(Response.json({description: "a".repeat(MAX_MATCH_TEXT_CHARS + 500)}));

        expect(await datasetTextForMatching(SEARCH_API, "id", impl)).toHaveLength(MAX_MATCH_TEXT_CHARS);
    });

    it("has nothing to match on for an unknown dataset or one without a description", async () => {
        expect(await datasetTextForMatching(SEARCH_API, "id", fakeFetch(new Response(null, {status: 404})).impl)).toBeNull();
        expect(await datasetTextForMatching(SEARCH_API, "id", fakeFetch(Response.json({description: null})).impl)).toBeNull();
        expect(await datasetTextForMatching(SEARCH_API, "id", fakeFetch(Response.json({description: " <br/> "})).impl)).toBeNull();
    });

    it("throws when the search backend fails, so the route can tell it from an empty match", async () => {
        await expect(datasetTextForMatching(SEARCH_API, "id", fakeFetch(new Response(null, {status: 503})).impl))
            .rejects.toBeInstanceOf(DatasetLookupError);
    });
});
