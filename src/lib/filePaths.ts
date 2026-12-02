/**
 * The segment the Coordinator puts in front of every path it crawls through
 * datahugger: `__ROOT__/data/a.csv` is `data/a.csv` at the dataset's root.
 * Paths from filedb come without it.
 */
export const DATASET_ROOT_SEGMENT = '__ROOT__';

/**
 * A file path's segments as shown to the user: split on "/", empty segments
 * dropped, and without a leading `__ROOT__`. A path that is only `__ROOT__`
 * keeps it, so a file never ends up without a name.
 *
 * Display only: `dataPath` and `filename` go back to the Coordinator unchanged
 * when a tool is launched.
 */
export const displayPathSegments = (path: string): string[] => {
    const segments = path.split('/').filter(Boolean);
    if (segments.length > 1 && segments[0] === DATASET_ROOT_SEGMENT) {
        return segments.slice(1);
    }
    return segments;
};

const LEADING_ROOT = new RegExp(`^/*${DATASET_ROOT_SEGMENT}/+`);

/**
 * A file path as shown to the user: `__ROOT__/data/a.csv` is `data/a.csv`. Only a
 * leading `__ROOT__/` is removed; any other path is returned exactly as it is, so a
 * download URL that filedb sends as the path keeps its `https://`. A path that is
 * only `__ROOT__` keeps it, as in {@link displayPathSegments}.
 */
export const displayPath = (path: string): string => path.replace(LEADING_ROOT, '') || path;
