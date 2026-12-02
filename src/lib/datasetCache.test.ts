import {describe, it, expect, vi, beforeEach, afterEach} from "vitest";
import {
    MAX_AGE_MS,
    MAX_ENTRIES,
    MAX_MATCH_TEXT_CHARS,
    cacheDatasetDescription,
    descriptionForMatching,
    matchText,
    readCachedDescription,
} from "./datasetCache";

const ID = "https://doi.org/10.17026/DANS-X3Z-BNN2";
const NOW = Date.UTC(2026, 11, 2, 12);

const keys = () => Array.from({length: localStorage.length}, (_, i) => localStorage.key(i));

describe("datasetCache", () => {
    beforeEach(() => localStorage.clear());
    afterEach(() => {
        vi.restoreAllMocks();
        localStorage.clear();
    });

    it("keeps the description as capped plain text, by dataset id", () => {
        cacheDatasetDescription(ID, `<p>Soil&nbsp;data</p>\n\n${"a".repeat(MAX_MATCH_TEXT_CHARS)}`, NOW);

        const text = readCachedDescription(ID, NOW);
        expect(text?.startsWith("Soil data a")).toBe(true);
        expect(text).toHaveLength(MAX_MATCH_TEXT_CHARS);
        expect(readCachedDescription("https://doi.org/10.1/other", NOW)).toBeNull();
    });

    it("keeps nothing for a dataset without a description", () => {
        cacheDatasetDescription(ID, null, NOW);
        cacheDatasetDescription(ID, " <br/> ", NOW);

        expect(keys()).toEqual([]);
        expect(readCachedDescription(ID, NOW)).toBeNull();
    });

    it("forgets a description once it is older than the maximum age", () => {
        cacheDatasetDescription(ID, "Soil data", NOW);

        expect(readCachedDescription(ID, NOW + MAX_AGE_MS)).toBe("Soil data");
        expect(readCachedDescription(ID, NOW + MAX_AGE_MS + 1)).toBeNull();
    });

    it("removes expired entries and the oldest ones when it keeps a new description", () => {
        cacheDatasetDescription("expired", "Old", NOW - MAX_AGE_MS - 1);
        for (let i = 0; i < MAX_ENTRIES; i++) {
            cacheDatasetDescription(`ds-${i}`, `Description ${i}`, NOW + i);
        }
        localStorage.setItem("unrelated", "kept");

        cacheDatasetDescription(ID, "Soil data", NOW + MAX_ENTRIES);

        const cached = keys().filter(k => k !== "unrelated");
        expect(cached).toHaveLength(MAX_ENTRIES);
        expect(readCachedDescription("expired", NOW)).toBeNull();
        expect(readCachedDescription("ds-0", NOW)).toBeNull();
        expect(readCachedDescription("ds-1", NOW)).toBe("Description 1");
        expect(readCachedDescription(ID, NOW + MAX_ENTRIES)).toBe("Soil data");
        expect(localStorage.getItem("unrelated")).toBe("kept");
    });

    it("treats a corrupt entry as missing", () => {
        localStorage.setItem(`dataplayer:description:${ID}`, "{not json");
        expect(readCachedDescription(ID, NOW)).toBeNull();

        localStorage.setItem(`dataplayer:description:${ID}`, JSON.stringify({description: 1, savedAt: NOW}));
        expect(readCachedDescription(ID, NOW)).toBeNull();
    });

    it("never throws when storage is full", () => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        vi.spyOn(localStorage, "setItem").mockImplementation(() => {
            throw new DOMException("full", "QuotaExceededError");
        });

        expect(() => cacheDatasetDescription(ID, "Soil data", NOW)).not.toThrow();
        expect(readCachedDescription(ID, NOW)).toBeNull();
    });

    it("reduces any text to what is matched on", () => {
        expect(descriptionForMatching("  <b>Leaf</b>\tarea &amp; index ")).toBe("Leaf area & index");
        expect(descriptionForMatching(undefined)).toBe("");
    });

    it("only collapses and caps posted text, without parsing HTML, so crafted input stays linear", () => {
        expect(matchText("  Leaf\n\n area <b>index</b> ")).toBe("Leaf area <b>index</b>");

        // The input CodeQL warns about for the HTML regexes, at the size of the server's body limit
        const crafted = "<style".repeat(16_000);
        const started = performance.now();
        expect(matchText(crafted)).toHaveLength(MAX_MATCH_TEXT_CHARS);
        expect(performance.now() - started).toBeLessThan(100);
    });
});
