import {useCallback, useEffect, useRef, useState, useSyncExternalStore} from 'react';
import {DatasetFilesQuery, DispatchResult, FileMeta, TaskStatus, ToolConfig, TypedValue} from '@/types/dataplayerTypes';
import {
    fetchFilesMetaByDatasetHandle,
    getDispatchResultById,
    getToolById,
    LaunchTaskError,
    matchToolsByDescription,
    searchToolsByText,
    startLaunchTask,
    taskStatusAsEventSource,
    ToolRegistryUnavailableError,
} from '@/lib/coordinatorApi';
import {useAuth} from './useAuth';
import {errorKind, trackEvent} from '@/lib/analytics';
import {readCachedDescription} from '@/lib/datasetCache';

export function buildSlotToFileMapping(
    mapping: Record<string, number>,
    files: FileMeta[]
): Record<string, FileMeta> {
    const result: Record<string, FileMeta> = {};
    for (const [slot, idxStr] of Object.entries(mapping)) {
        const idx = Number(idxStr);
        result[slot] = files[idx];
    }
    return result;
}

export function useTaskLauncher() {
    const [taskId, setTaskId] = useState<string | null>(null);
    const [taskResult, setTaskResult] = useState<DispatchResult | null>(null);
    const esRef = useRef<EventSource | null>(null);

    const resetTask = () => {
        setTaskId(null);
        setTaskResult(null);
    };

    useEffect(() => {
        return () => {
            esRef.current?.close(); // cleanup on unmount
        };
    }, []);
    const {user: userInfo} = useAuth();

    const launch = async (
        toolId: string,
        datasetUrl: string,
        datasetTitle: string,
        value_mapping: Record<string, TypedValue>,
        files: Record<string, FileMeta>,
        callbacks: {
            onState: (data: TaskStatus) => void;
            onSuccess: (rocrate: string | null) => void;
            onError: (err: unknown) => void;
        },
        // Analytics only: the registry name reads better in a report than a uuid.
        toolName: string = toolId,
        // Analytics only: the dataset the tool is linked to, from `datasetRefParam`.
        // Every launch event names it, so outcomes can be counted per dataset.
        datasetRef: string = 'unknown',
    ) => {
        // The launch is the point of the whole page, so its outcome is measured
        // end to end from here, where the task states arrive first-hand.
        const submittedAt = Date.now();
        trackEvent('Data Player', 'launch_submitted', `${toolName}:${datasetRef}`, Object.keys(files).length);
        const reportFailure = (reason: string) =>
            trackEvent('Data Player', 'launch_failed', `${toolName}:${reason}:${datasetRef}`, Date.now() - submittedAt);

        try {
            esRef.current?.close();

            const {taskId: id, rocrate} = await startLaunchTask(userInfo, toolId, datasetUrl, datasetTitle, value_mapping, files);
            setTaskId(id);

            const es = taskStatusAsEventSource(id);
            esRef.current = es;

            es.onerror = (err) => {
                es.close();
                esRef.current = null;
                reportFailure('stream_error');
                callbacks.onError(err);
            };

            es.addEventListener("state", async (event) => {
                const data: TaskStatus = JSON.parse(event.data);
                callbacks.onState(data);

                if (data.state === "READY") {
                    es.close();
                    esRef.current = null;

                    const result = await getDispatchResultById(id);
                    setTaskResult(result);
                    trackEvent('Data Player', 'launch_succeeded', `${toolName}:${datasetRef}`, Date.now() - submittedAt);
                    callbacks.onSuccess(rocrate);
                } else if (data.state === "EXCEPTION" || data.state === "DROPPED") {
                    es.close();
                    esRef.current = null;
                    reportFailure(data.state);
                    // Hand back the crate the task was started with, so the user can
                    // still submit it themselves.
                    callbacks.onError(new LaunchTaskError(`Task failed with state: ${data.state}`, rocrate));
                }
            });

        } catch (err) {
            reportFailure(errorKind(err));
            callbacks.onError(err);
        }
    };
    return {taskId, taskResult, launch, resetTask};
}

export const areAllParametersMapped = (
    config: ToolConfig | null,
    valueParametersMapping: Record<string, TypedValue>,
): boolean => {
    if (!config) return false;

    const valueMapped = new Set(Object.keys(valueParametersMapping));

    return config.slots.filter((p) => !p.isOptional).every(param => valueMapped.has(param.name));
};

/**
 * The pieces the coordinator needs to list a dataset's files. The matchmaker
 * passes everything it knows through verbatim and leaves the choice to the
 * coordinator: `recordId` + `harvestUrl` is filedb's unique key for a record,
 * while `datasetUrl` is the canonical URL and the fallback for a datahugger crawl.
 * A doi.org `datasetUrl` keeps its `https://doi.org/` prefix: the coordinator
 * strips it itself for its filedb lookup and needs the full URL for datahugger.
 */
export function datasetFilesQuery(datasetUrl: string | null, recordId: string | null, harvestUrl: string | null): DatasetFilesQuery {
    return {datasetUrl, recordId, harvestUrl};
}

export function useDataset(query: DatasetFilesQuery | null, enabled: boolean = true, repo: string = 'unknown') {
    const [isFilesLoading, setIsFilesLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [files, setFiles] = useState<FileMeta[]>([]);
    const [source, setSource] = useState<string | null>(null);

    const resetDataset = () => {
        setFiles([]);
        setError(null);
        setSource(null);
    };

    useEffect(() => {
        // Wait until enabled (e.g. the user is authenticated) before hitting the
        // coordinator API — otherwise the call fails and surfaces a misleading
        // "failed to fetch files" error while the login prompt is shown.
        if (!enabled) return;

        const load = async () => {
            if (!query?.datasetUrl) {
                setIsFilesLoading(false);
                setError("No dataset ID provided");
                return;
            }
            console.log("Start loading");
            try {
                setIsFilesLoading(true);
                const {files: fetchedFiles, source: fetchedSource} = await fetchFilesMetaByDatasetHandle(query);
                setFiles(fetchedFiles);
                setSource(fetchedSource);
                // Zero included: an empty listing is a finding about the repository.
                trackEvent('Data Player', 'files_loaded', repo, fetchedFiles.length);
            } catch (err) {
                console.error(err);
                trackEvent('Data Player', 'files_failed', `${repo}:${errorKind(err)}`);
                setError("Failed to fetch files");
            } finally {
                setIsFilesLoading(false);
                console.log("Finished loading");
            }
        };

        load();
    }, [query, enabled, repo]);

    return {isFilesLoading, files, source, error, resetDataset};
}

/**
 * Tools suggested for a dataset, matched by the coordinator against the description the search
 * page left for it in localStorage (`datasetCache.ts`). A link opened without a Play click, such
 * as a shared one, has none and asks nothing. Waits for `enabled` (a signed-in user) because every
 * match costs an LLM call.
 */
export function useDatasetToQueryTool(datasetId: string | null, enabled: boolean) {
    const [attempt, setAttempt] = useState(0);
    // The answer to one request, tagged with the dataset and attempt it was for, so a stale answer
    // never shows and loading needs no state of its own.
    const [answer, setAnswer] = useState<ToolMatchAnswer | null>(null);
    // `undefined` on the server and while hydrating, which have no localStorage, so the first client
    // render matches the server's; then the description, or null when there is none.
    const description = useSyncExternalStore(
        subscribeToStorage,
        () => readCachedDescription(datasetId),
        () => undefined,
    );
    const requestKey = datasetId && description ? `${attempt}:${datasetId}` : null;

    useEffect(() => {
        if (!requestKey || !description || !enabled) return;

        const controller = new AbortController();
        matchToolsByDescription(description, controller.signal)
            .then((tools) => {
                if (controller.signal.aborted) return;
                setAnswer({key: requestKey, tools, error: null});
                // The count only: no dataset text is reported.
                trackEvent('Data Player', 'tools_listed', 'description_match', Object.keys(tools).length);
            })
            .catch((err) => {
                if (controller.signal.aborted) return;
                console.error('Failed to match tools:', err);
                setAnswer({key: requestKey, tools: NO_TOOLS, error: err instanceof Error ? err.message : String(err)});
            });

        // Cancels the request itself, not only its answer, so a closed page stops paying for it.
        return () => controller.abort();
    }, [requestKey, description, enabled]);

    const retry = useCallback(() => setAttempt((n) => n + 1), []);
    const current = answer && answer.key === requestKey ? answer : null;

    return {
        queryToolResults: current?.tools ?? NO_TOOLS,
        // Loading until this dataset's answer is in, from the first render on (the server's too),
        // so the page hydrates with the spinner instead of a "No tools found." about to be replaced.
        isLoading: description === undefined ? !!datasetId : !!requestKey && !current,
        error: current?.error ?? null,
        retry,
    };
}

/** Re-reads the description when another tab changes localStorage. */
function subscribeToStorage(onChange: () => void): () => void {
    window.addEventListener('storage', onChange);
    return () => window.removeEventListener('storage', onChange);
}

interface ToolMatchAnswer {
    key: string;
    tools: Record<string, ToolConfig>;
    error: string | null;
}

const NO_TOOLS: Record<string, ToolConfig> = {};

export function useSearchTextToQueryTool(toolSearchText: string) {
    const [debouncedSearch, setDebouncedSearch] = useState("");
    const [queryToolResults, setQueryToolResults] = useState<Record<string, ToolConfig>>({});
    const [searchStatus, setSearchStatus] = useState<ToolConfigStatus>('idle');
    const [searchError, setSearchError] = useState<string | null>(null);
    const [toolRegistryUrl, setToolRegistryUrl] = useState<string | null>(null);

    useEffect(() => {
        let cancelled = false;

        async function load() {
            if (debouncedSearch.trim().length < 2) {
                if (!cancelled) {
                    setSearchStatus('idle');
                    setSearchError(null);
                    setToolRegistryUrl(null);
                }
                return;
            }

            if (!cancelled) {
                setSearchStatus('loading');
                setSearchError(null);
                setToolRegistryUrl(null);
            }

            try {
                const tools = await searchToolsByText(debouncedSearch);
                if (!cancelled) {
                    setQueryToolResults(tools);
                    setSearchStatus('loaded');
                    // The count only: the search text itself is never reported.
                    trackEvent('Data Player', 'tools_listed', 'text_search', Object.keys(tools).length);
                }
            } catch (err) {
                if (!cancelled) {
                    setQueryToolResults({});
                    setSearchError(err instanceof Error ? err.message : String(err));
                    setToolRegistryUrl(err instanceof ToolRegistryUnavailableError ? err.url : null);
                    setSearchStatus('error');
                }
            }
        }

        load();

        return () => {
            cancelled = true;
        };
    }, [debouncedSearch]);

    useEffect(() => {
        const timeout = setTimeout(() => {
            setDebouncedSearch(toolSearchText);
        }, 500);

        return () => clearTimeout(timeout);
    }, [toolSearchText]);

    return {debouncedSearch, queryToolResults, searchStatus, searchError, toolRegistryUrl};
}

export type ToolConfigStatus = 'idle' | 'loading' | 'loaded' | 'error';

/** how long to wait for the coordinator's tool config before giving up so the
 * map-files step never dead-ends on "Loading tool config…". */
const TOOL_CONFIG_TIMEOUT_MS = 15_000;

export function useSelectedToolId(selectedToolId: string | null): {
    toolConfig: ToolConfig | null;
    status: ToolConfigStatus;
    error: string | null;
    retry: () => void;
} {
    const [toolConfig, setToolConfig] = useState<ToolConfig | null>(null);
    const [status, setStatus] = useState<ToolConfigStatus>('idle');
    const [error, setError] = useState<string | null>(null);
    const [reloadKey, setReloadKey] = useState(0);

    useEffect(() => {
        if (selectedToolId == null) return;

        let cancelled = false;
        let timer: ReturnType<typeof setTimeout>;

        const load = async () => {
            setStatus('loading');
            setError(null);
            setToolConfig(null);

            // Race the request against a timeout so a hung/never-returning
            // coordinator call surfaces an error (with a retry path) instead of
            // spinning on "Loading tool config…" forever.
            const timeout = new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(new Error('timeout')), TOOL_CONFIG_TIMEOUT_MS);
            });

            try {
                const config = await Promise.race([getToolById(selectedToolId), timeout]);
                if (cancelled) return;
                setToolConfig(config as ToolConfig);
                setStatus('loaded');
            } catch (err) {
                if (cancelled) return;
                console.error('Failed to load tool config', err);
                const timedOut = err instanceof Error && err.message === 'timeout';
                trackEvent('Data Player', 'tool_config_failed', timedOut ? 'timeout' : 'error');
                setStatus('error');
                setError(
                    timedOut
                        ? 'Loading the tool configuration timed out. The service may be unavailable.'
                        : 'Failed to load the tool configuration.'
                );
            } finally {
                clearTimeout(timer);
            }
        };

        load();

        return () => {
            cancelled = true;
            clearTimeout(timer);
        };
    }, [selectedToolId, reloadKey]);

    const retry = () => setReloadKey((k) => k + 1);

    return {toolConfig, status, error, retry};
}
