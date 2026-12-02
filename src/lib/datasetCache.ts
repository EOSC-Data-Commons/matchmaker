/**
 * Hands a dataset's description from the search page to the Data Player tab it opens, through
 * localStorage, so the Data Player can match tools on it. The description is too long for the
 * URL. A shared Data Player link has no entry here, so it gets no tool suggestions: this is an
 * interim handoff until the description can be looked up by the dataset's key on the server.
 *
 * Entries are keyed by the dataset id (the `datasetId` of the Data Player URL). They expire after
 * `MAX_AGE_MS`, and at most `MAX_ENTRIES` are kept, so the cache never fills the origin's storage.
 * Every access is guarded: there is no window during SSR, and storage can be blocked or full.
 */
import {stripHtml} from "./utils";

const PREFIX = "dataplayer:description:";

/** How long a description stays usable after the Play click. */
export const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/** How many descriptions are kept at most. */
export const MAX_ENTRIES = 50;

/** Upper bound on the text matched on, to keep the cost of one LLM call bounded. */
export const MAX_MATCH_TEXT_CHARS = 4000;

interface CachedDescription {
    description: string;
    savedAt: number;
}

/**
 * A description as the plain text tools are matched on: no HTML, single spaces, at most
 * `MAX_MATCH_TEXT_CHARS` characters. Empty when there is nothing to match on.
 */
export function descriptionForMatching(description: string | null | undefined): string {
    return matchText(stripHtml(description ?? ""));
}

/**
 * Single spaces and at most `MAX_MATCH_TEXT_CHARS` characters, in linear time. This is all the
 * server does to a description a client posts: it does not parse HTML in client input, because the
 * regexes in `stripHtml` can take polynomial time on a crafted string (CodeQL js/polynomial-redos).
 * The Data Player posts text that `descriptionForMatching` already cleaned.
 */
export function matchText(text: string): string {
    return text.replace(/\s+/g, " ").trim().slice(0, MAX_MATCH_TEXT_CHARS);
}

/** Leaves the description of `datasetId` for the Data Player, if there is one to match on. */
export function cacheDatasetDescription(
    datasetId: string,
    description: string | null | undefined,
    now: number = Date.now(),
): void {
    const store = storage();
    const text = descriptionForMatching(description);
    if (!store || !datasetId || !text) return;

    try {
        pruneDescriptions(store, now);
        const entry: CachedDescription = {description: text, savedAt: now};
        store.setItem(PREFIX + datasetId, JSON.stringify(entry));
    } catch (err) {
        // Full or blocked storage only costs the suggestions, never the Play click.
        console.warn("Could not keep the dataset description for the Data Player", err);
    }
}

/** The description the search page left for `datasetId`, or null when there is none or it expired. */
export function readCachedDescription(datasetId: string | null, now: number = Date.now()): string | null {
    const store = storage();
    if (!store || !datasetId) return null;

    try {
        const entry = parse(store.getItem(PREFIX + datasetId));
        return entry && now - entry.savedAt <= MAX_AGE_MS ? entry.description : null;
    } catch {
        return null;
    }
}

/** Removes expired entries, then the oldest ones, leaving room for one more. */
function pruneDescriptions(store: Storage, now: number): void {
    const keys: string[] = [];
    for (let i = 0; i < store.length; i++) {
        const key = store.key(i);
        if (key?.startsWith(PREFIX)) keys.push(key);
    }

    const live: { key: string; savedAt: number }[] = [];
    for (const key of keys) {
        const entry = parse(store.getItem(key));
        if (entry && now - entry.savedAt <= MAX_AGE_MS) {
            live.push({key, savedAt: entry.savedAt});
        } else {
            store.removeItem(key);
        }
    }

    live.sort((a, b) => a.savedAt - b.savedAt);
    for (const {key} of live.slice(0, Math.max(0, live.length - (MAX_ENTRIES - 1)))) {
        store.removeItem(key);
    }
}

function parse(raw: string | null): CachedDescription | null {
    if (!raw) return null;
    try {
        const value: unknown = JSON.parse(raw);
        if (
            typeof value === "object" && value !== null
            && typeof (value as CachedDescription).description === "string"
            && typeof (value as CachedDescription).savedAt === "number"
        ) {
            return value as CachedDescription;
        }
    } catch {
        // A corrupt entry is treated as missing, and pruned on the next write.
    }
    return null;
}

function storage(): Storage | null {
    try {
        return typeof window !== "undefined" ? localStorage : null;
    } catch {
        // Accessing localStorage throws when the browser blocks it.
        return null;
    }
}
