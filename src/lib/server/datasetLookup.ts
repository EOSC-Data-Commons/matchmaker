/**
 * The text the coordinator matches tools against, read from the search backend by the dataset's
 * id. The Data Player only sends the id it has in its URL: looking the description up here keeps
 * long descriptions out of URLs, works for shared links, and means the text sent to the LLM is
 * always the indexed record's, never whatever a client chose to post.
 */
import {stripHtml} from "../utils";

/** Upper bound on the text sent for matching, to keep the cost of one LLM call bounded. */
export const MAX_MATCH_TEXT_CHARS = 4000;

const LOOKUP_TIMEOUT_MS = 10_000;

/** The search backend answered, but not with a dataset or a "not found". */
export class DatasetLookupError extends Error {
    constructor(readonly status: number) {
        super(`Dataset lookup failed (${status})`);
        this.name = "DatasetLookupError";
    }
}

/**
 * The description of the dataset whose search hit has `datasetId` as its `_id`, as plain text of
 * at most `MAX_MATCH_TEXT_CHARS`. Null when the search backend does not know the dataset or it has
 * no description, since then there is nothing to match on.
 */
export async function datasetTextForMatching(
    searchApiUrl: string,
    datasetId: string,
    fetchImpl: typeof fetch = fetch,
): Promise<string | null> {
    const res = await fetchImpl(`${searchApiUrl}/dataset?id=${encodeURIComponent(datasetId)}`, {
        headers: {Accept: "application/json"},
        signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new DatasetLookupError(res.status);

    const hit = await res.json() as { description?: string | null };
    const text = stripHtml(hit.description ?? "").replace(/\s+/g, " ").trim();
    return text ? text.slice(0, MAX_MATCH_TEXT_CHARS) : null;
}
