import {useEffect, useMemo, useState} from 'react';
import {useSearchParams, useNavigate} from 'react-router';
import {User} from 'lucide-react';
import {Footer} from '../components/Footer';
import {useAuth} from '@/hooks/useAuth.ts';
import {loginWithReturn} from '@/lib/authRedirect.ts';
import dataCommonsIconBlue from '@/assets/data-commons-icon-blue.svg';
import {DispatchResult, FileMeta, TaskState, TaskStatus, TypedValue} from '@/types/dataplayerTypes';
import {fetchFilesMetaByDatasetHandle, LaunchTaskError} from '@/lib/coordinatorApi';
import {DataplayInput} from '@/components/DataplayInput';

import {
    useTaskLauncher,
    areAllParametersMapped,
    datasetFilesQuery,
    useDataset,
    useDatasetToQueryTool,
    useSearchTextToQueryTool,
    useSelectedToolId,
} from '@/hooks/useDataplayerHooks';

import {ToolSelectionStep} from '@/components/dataplayer/ToolSelectionStep';
import {SlotsMappingAndFilesSetStep} from '@/components/dataplayer/slotsMappingAndFilesSetStep';
import {MonitoringStep} from '@/components/dataplayer/MonitoringStep';
import {FilesList} from '@/components/dataplayer/FilesList';
import {FairAssessmentCard} from '@/components/dataplayer/FairAssessmentCard';
import useMatomo from '@/hooks/useMatomo.ts';
import {datasetRefParam, repoCodeParam} from '@/lib/analytics.ts';

export interface TaskStatusResponse {
    status: TaskStatus;
    result?: DispatchResult;
    error?: string;
}

export type StepType = 'select-analysis' | 'map-files' | 'submitting' | 'monitoring';

export const DataplayerPage = () => {
    const [searchParams] = useSearchParams();

    const datasetTitle = searchParams.get('title');
    const datasetUrl = searchParams.get('datasetId');
    // The search page sends the DOI when the dataset has one. Older links (and any
    // opened before that change) only carry `datasetId`, which is often a DOI URL
    // anyway, so it is a usable fallback rather than a reason to hide the card. An
    // empty or blank `pid` falls back the same way.
    const datasetPid = searchParams.get('pid')?.trim() || datasetUrl;
    // Names this page's events by where the dataset came from, so file loading
    // and analyses can be read per repository. Never shown, only reported.
    const datasetRepo = repoCodeParam(searchParams.get('repo'));
    // Which dataset a tool is launched on, for the launch events: the DOI when there
    // is one, else the dataset URL. Never shown, only reported.
    const datasetRef = datasetRefParam(datasetPid);
    // The files are looked up by everything the search page knows about the
    // dataset: its URL, its filedb record identifier and the harvest endpoint the
    // identifier belongs to (see datasetFilesQuery). The coordinator decides which
    // of these to use; `datasetUrl` stays the dataset's URL for everything else,
    // launching included.
    const filesQuery = useMemo(
        () => datasetFilesQuery(
            datasetUrl,
            searchParams.get('recordId'),
            searchParams.get('harvestUrl'),
        ),
        [datasetUrl, searchParams],
    );
    const navigate = useNavigate();

    const {user, loading: userLoading} = useAuth();
    const {trackEvent} = useMatomo();

    // Step management
    const [currentStep, setCurrentStep] = useState<StepType>('select-analysis');
    // tool uuid
    const [selectedToolId, setSelectedToolId] = useState<string>(null);

    // File management
    const [filesMapping, setFilesMapping] = useState<Record<string, [FileMeta, string]>>({});
    const [valueParametersMapping, setValueParametersMapping] = useState<Record<string, TypedValue>>({});


    const isAuthenticated = !userLoading && !!user;
    const gateShown = !userLoading && !user;
    useEffect(() => {
        if (gateShown) trackEvent('Auth', 'gate_shown', 'data_player');
    }, [gateShown, trackEvent]);
    const {isFilesLoading, files, source, error, resetDataset} = useDataset(filesQuery, isAuthenticated, datasetRepo);
    const [isAdding, setIsAdding] = useState(false);
    const [fileGroups, setFileGroups] = useState<FileMeta[][]>([]);

    const allFiles = useMemo(
        () => [...fileGroups.flat(), ...files],
        [fileGroups, files]
    );


    // Submission tracking
    const [statusMessage, setStatusMessage] = useState('');
    const [statusType, setStatusType] = useState<TaskState>('PENDING');
    // RO-Crate JSON the dispatcher was sent, from a successful or failed launch, offered
    // to the user for download.
    const [rocrateDownload, setRocrateDownload] = useState<string | null>(null);

    const [toolSearchText, setToolSearchText] = useState("");

    // Suggested tools, matched on the description the search page left in localStorage for this
    // dataset. A link opened without a Play click (a shared one) gets no suggestions.
    const {
        queryToolResults: toolMatchResults,
        isLoading: isToolMatchLoading,
        error: toolMatchError,
        retry: retryToolMatch,
    } = useDatasetToQueryTool(datasetUrl, isAuthenticated);
    const {
        debouncedSearch,
        queryToolResults: toolSearchResults,
        searchError,
        toolRegistryUrl
    } = useSearchTextToQueryTool(toolSearchText);

    // Once the user types a search, the list shows its results instead of the suggestions, and
    // the suggestions' loading state and error no longer apply to it.
    const isTextSearch = debouncedSearch.trim().length >= 2;
    const queryToolResults = isTextSearch ? toolSearchResults : toolMatchResults;

    const {
        toolConfig,
        status: toolConfigStatus,
        error: toolConfigError,
        retry: retryToolConfig
    } = useSelectedToolId(selectedToolId);

    const handleAddGroup = async (datasetHandle: string) => {
        try {
            setIsAdding(true);

            const {files: newFiles} = await fetchFilesMetaByDatasetHandle({
                datasetUrl: datasetHandle,
                recordId: null,
                harvestUrl: null,
            });

            setFileGroups((prev) => [...prev, newFiles]);
            trackEvent('Data Player', 'additional_dataset_added', undefined, fileGroups.length + 1);
        } catch (err) {
            console.error("Failed to fetch files", err);
            trackEvent('Data Player', 'additional_dataset_failed', undefined, fileGroups.length);
        } finally {
            setIsAdding(false);
        }
    };

    const handleRemoveGroup = (index: number) => {
        setFileGroups((prev) => prev.filter((_, i) => i !== index));
    };

    const handleResetGroups = () => {
        setFileGroups([]);
    };

    const addToFilesSet = (slotName: string, fileMeta: FileMeta, renameTo: string) => {
        setFilesMapping(prev => {
            const newMapping = {...prev};

            newMapping[slotName] = [fileMeta, renameTo];

            return newMapping;
        });
    };

    const removeFromFilesSet = (slotName: string) => {
        setFilesMapping(prev => {
            const newMapping = {...prev};
            delete newMapping[slotName];
            return newMapping;
        });
    };

    const handleValueSlotSet = (slotName: string, value: TypedValue) => {
        setValueParametersMapping(prev => {
            const newMapping = {...prev};

            // this ensure the "required parameters" block refresh
            if (value === "" || value === null) {
                delete newMapping[slotName];
                return newMapping;
            }

            newMapping[slotName] = value;
            return newMapping;
        });
    };

    // Handle tool selection
    const handleToolSelect = async (tool_id: string) => {
        if (!tool_id) return;

        setSelectedToolId(tool_id);
        setCurrentStep('map-files');
    };

    const {taskId, taskResult, launch, resetTask} = useTaskLauncher();
    const handleSubmit = async () => {
        if (!selectedToolId) return;

        try {
            setCurrentStep("submitting");
            setStatusMessage("Preparing Virtual Research Environment metadata...");
            setStatusType("PENDING");
            setRocrateDownload(null);

            console.log("selected tool id:" + selectedToolId);
            const slotToValueMapping = valueParametersMapping;

            // console.warn(slotToValueMapping);
            // console.warn(slotToFileMapping);
            // TODO: Need to do the checking before launch, pop warning if rename target conflict.
            const files: Record<string, FileMeta> =
                Object.fromEntries(
                    Object.values(filesMapping).map(([fileMeta, key]) => [key, fileMeta])
                );

            await launch(selectedToolId, datasetUrl, datasetTitle, slotToValueMapping, files, {
                onState: (data) => {
                    setStatusMessage(data.message);
                    setStatusType(data.state);
                    // console.warn(data.state);
                },

                onSuccess: (rocrate) => {
                    // The launch events are named by tool and dataset; this one is
                    // named by repository, so analyses can be counted per data source.
                    trackEvent('Data Player', 'dataset_analysed', datasetRepo);
                    setRocrateDownload(rocrate);
                    setCurrentStep("monitoring");
                    setStatusMessage("Virtual Research Environment task completed!");
                },

                onError: (err) => {
                    console.error(err);
                    setRocrateDownload(err instanceof LaunchTaskError ? err.rocrate : null);
                    setStatusMessage(err instanceof Error ? err.message : "Failed to launch the tool. Please try again.");
                    setStatusType("EXCEPTION");
                    // Stay on the monitoring step so the EXCEPTION is actually rendered.
                    // Returning to 'map-files' here unmounts MonitoringStep — the only
                    // place the error is shown — so the failure looked silent.
                    setCurrentStep("monitoring");
                },
            }, toolConfig?.name ?? selectedToolId, datasetRef);
        } catch (err) {
            console.error(err);
            setStatusMessage(err instanceof Error ? err.message : "Unknown error");
            setStatusType("EXCEPTION");
            setCurrentStep("monitoring");
        }
    };

    const handleStartOver = () => {
        setCurrentStep('select-analysis');
        setSelectedToolId(null);
        resetDataset();
        setFilesMapping({});
        setValueParametersMapping({});
        setRocrateDownload(null);
        resetTask();
    };

    return (
        <div className="min-h-screen flex flex-col bg-eosc-bg font-light items-center">
            {!userLoading && !user && (
                <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4 backdrop-blur-sm">
                    <div
                        className="bg-white rounded-xl shadow-xl max-w-md w-full p-8 text-center border border-gray-100">
                        <div
                            className="w-16 h-16 bg-blue-100 text-blue-600 rounded-full flex items-center justify-center mx-auto mb-5 shadow-sm">
                            <User className="h-8 w-8"/>
                        </div>
                        <h2 className="text-2xl font-semibold text-gray-900 mb-3">Authentication Required</h2>
                        <p className="text-gray-600 mb-8 leading-relaxed">
                            Please log in to your account to load this dataset's files and run analysis tools in the
                            Data Sandbox.
                        </p>
                        <div className="flex flex-col gap-3">
                            <button
                                onClick={() => loginWithReturn('gate_data_player')}
                                className="w-full bg-blue-600 hover:bg-blue-700 text-white font-medium py-3 px-4 rounded-lg transition-colors shadow-sm cursor-pointer"
                            >
                                Log In to Continue
                            </button>
                            <button
                                onClick={() => navigate('/')}
                                className="w-full bg-white hover:bg-gray-50 text-gray-700 border border-gray-200 font-medium py-3 px-4 rounded-lg transition-colors cursor-pointer"
                            >
                                Return to Home
                            </button>
                        </div>
                    </div>
                </div>
            )}
            <header
                className="w-full bg-white flex justify-between items-center p-4 sm:p-6 border-b border-eosc-border shrink-0">
                <img src={dataCommonsIconBlue} alt="EOSC" className="w-16 h-9 cursor-pointer"
                     onClick={() => navigate('/')}/>
                <p className="text-sm font-light text-eosc-gray">Data Sandbox</p>
            </header>

            <div className="w-full max-w-7xl mx-auto grow flex flex-col px-4 py-8 gap-8">
                {/* Top Section */}
                <div className="flex flex-col gap-4">
                    {datasetTitle && (
                        <div className="bg-white rounded-xl border border-eosc-border p-6 shadow-sm">
                            <p className="text-sm text-eosc-gray mb-1">Dataset</p>
                            <h1 className="text-xl font-light text-eosc-text">{datasetTitle}</h1>
                        </div>
                    )}
                </div>

                {/* Main Content Area */}
                <div className="flex flex-col lg:flex-row gap-8">
                    {/* Left Panel: Files */}
                    <div className="w-full lg:w-2/4 flex flex-col gap-6">
                        <div className="bg-white rounded-xl border border-eosc-border p-6 shadow-sm">
                            <h2 className="text-lg font-light text-eosc-text mb-4">Files</h2>
                            <FilesList files={files} isFilesLoading={isFilesLoading} error={error} source={source}/>
                        </div>

                        <FairAssessmentCard pid={datasetPid}/>

                        <div
                            className="bg-white rounded-xl border border-eosc-border p-6 shadow-sm flex flex-col gap-4 ">
                            <div className="flex items-center justify-between">
                                <h2 className="text-lg font-light text-eosc-text">Additional Datasets</h2>
                                {fileGroups.length > 0 && (
                                    <button
                                        type="button"
                                        onClick={handleResetGroups}
                                        className="text-sm text-eosc-gray hover:text-red-500 font-light transition-colors cursor-pointer"
                                    >
                                        Reset all
                                    </button>
                                )}
                            </div>
                            <DataplayInput
                                label={isAdding ? "Loading..." : "Add"}
                                onPlay={handleAddGroup}
                                className="w-full"
                                loading={isAdding}
                            />

                            {isAdding && (
                                <div className="flex justify-center mt-2">
                                    <div
                                        className="w-6 h-6 border-2 border-gray-300 border-t-eosc-light-blue rounded-full animate-spin"/>
                                </div>
                            )}

                            {fileGroups.map((group, idx) => (
                                <div key={idx} className="mt-2 border-t border-eosc-border pt-4">
                                    <div className="flex items-center justify-between mb-2">
                                        <h3 className="text-md font-light text-eosc-text">
                                            Group {idx + 1}
                                        </h3>
                                        <button
                                            type="button"
                                            onClick={() => handleRemoveGroup(idx)}
                                            className="text-sm text-eosc-gray hover:text-red-500 font-light transition-colors cursor-pointer"
                                        >
                                            Remove
                                        </button>
                                    </div>
                                    <FilesList files={group} isFilesLoading={false} error={null}/>
                                </div>
                            ))}
                        </div>
                    </div>

                    {/* Right Panel: Tools / Steps */}
                    <div className="w-full lg:w-2/4 flex flex-col">
                        <div className="bg-white rounded-xl border border-eosc-border p-6 shadow-sm min-h-100">
                            {currentStep === 'select-analysis' && (
                                <ToolSelectionStep
                                    toolSearchText={toolSearchText}
                                    setToolSearchText={setToolSearchText}
                                    isToolsLoading={!isTextSearch && isToolMatchLoading}
                                    queryToolResults={queryToolResults}
                                    handleToolSelect={handleToolSelect}
                                    searchError={isTextSearch ? searchError : null}
                                    toolRegistryUrl={isTextSearch ? toolRegistryUrl : null}
                                    matchError={isTextSearch ? null : toolMatchError}
                                    onRetryMatch={retryToolMatch}
                                />
                            )}
                            {currentStep === 'map-files' && (
                                <SlotsMappingAndFilesSetStep
                                    selectedToolId={selectedToolId}
                                    toolConfig={toolConfig}
                                    toolConfigStatus={toolConfigStatus}
                                    toolConfigError={toolConfigError}
                                    onRetryToolConfig={retryToolConfig}
                                    files={allFiles}
                                    filesMapping={filesMapping}
                                    valueParametersMapping={valueParametersMapping}
                                    addToFilesSet={addToFilesSet}
                                    removeFromFilesSet={removeFromFilesSet}
                                    handleValueSlotSet={handleValueSlotSet}
                                    allParametersMapped={areAllParametersMapped(toolConfig, valueParametersMapping)}
                                    onReselectTool={handleStartOver}
                                    onSubmit={handleSubmit}
                                />
                            )}
                            {(currentStep === 'submitting' || currentStep === 'monitoring') && (
                                <MonitoringStep
                                    statusType={statusType}
                                    statusMessage={statusMessage}
                                    datasetTitle={datasetTitle}
                                    datasetRef={datasetRef}
                                    selectedToolId={selectedToolId}
                                    toolConfig={toolConfig}
                                    taskId={taskId}
                                    taskResult={taskResult}
                                    rocrate={rocrateDownload}
                                    onStartOver={handleStartOver}
                                    onBackToConfig={() => setCurrentStep('map-files')}
                                />
                            )}
                        </div>
                    </div>
                </div>
            </div>

            <Footer/>
        </div>
    );
};

export default DataplayerPage;
