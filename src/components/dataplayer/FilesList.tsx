import {LoaderIcon, FolderX, Database, Globe, Info} from 'lucide-react';
import {FileMeta} from '@/types/dataplayerTypes';
import {FileTree} from '@/components/dataplayer/FileTree';

interface FilesListProps {
    files: FileMeta[];
    isFilesLoading: boolean;
    error: string | null;
    source?: string | null;
}

const DATAHUGGER_NG_URL = 'https://github.com/EOSC-Data-Commons/datahugger-ng';

// The icon stays left of the text, and the text (with its link) wraps as one sentence.
const TAG = 'inline-flex items-start gap-1.5 self-start rounded-md border px-2.5 py-1 text-xs font-light';
const ICON = 'h-3.5 w-3.5 shrink-0 mt-px';

// Where the coordinator got the file list: filedb (the harvested metadata) or a live
// crawl of the source repository by datahugger-ng. Shown as a coloured tag above the
// list so the two can be told apart at a glance.
const SourceLabel = ({source}: {source: string}) => {
    if (source === 'filedb') {
        return (
            <p className={`${TAG} bg-blue-50 border-blue-200 text-blue-800`}>
                <Database className={ICON} aria-hidden="true"/>
                <span>File list from the harvested metadata</span>
            </p>
        );
    }
    if (source === 'datahugger') {
        return (
            <p className={`${TAG} bg-violet-50 border-violet-200 text-violet-800`}>
                <Globe className={ICON} aria-hidden="true"/>
                <span>
                    File list fetched live from the source repository by{' '}
                    <a
                        href={DATAHUGGER_NG_URL}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="underline hover:text-violet-950"
                    >
                        datahugger-ng
                    </a>
                </span>
            </p>
        );
    }
    return (
        <p className={`${TAG} bg-gray-50 border-gray-200 text-gray-700`}>
            <Info className={ICON} aria-hidden="true"/>
            <span>File list from {source}</span>
        </p>
    );
};

export const FilesList = ({files, isFilesLoading, error, source}: FilesListProps) => {
    if (isFilesLoading) {
        return (
            <div
                className="p-4 bg-white rounded-lg border border-eosc-border flex items-center gap-3">
                <LoaderIcon className="h-5 w-5 text-eosc-light-blue animate-spin shrink-0"/>
                <p className="text-sm font-light text-eosc-text">Loading files from FileMetrix...</p>
            </div>
        );
    }

    if (error) {
        return (
            <div className="p-4 bg-red-50 rounded-lg border border-red-200">
                <p className="text-sm text-red-600 font-light wrap-break-word">{error}</p>
            </div>
        );
    }

    if (!files || !files.length) {
        return (
            <div
                className="p-8 text-center bg-white rounded-lg border border-eosc-border flex flex-col items-center justify-center gap-3 min-h-18.75">
                <FolderX className="h-8 w-8 text-eosc-gray shrink-0"/>
                <div>
                    <p className="text-sm font-light text-eosc-text">No accessible files for this dataset.</p>
                    <p className="text-sm font-light text-eosc-gray mt-1">
                        It may not be published with downloadable files, or they aren't reachable through the sandbox.
                        Try opening the dataset at its source repository.
                    </p>
                </div>
            </div>
        );
    }

    return (
        <div className="flex flex-col gap-2">
            {source && <SourceLabel source={source}/>}
            <FileTree files={files}/>
        </div>
    );
};