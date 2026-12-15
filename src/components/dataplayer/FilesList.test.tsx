import {describe, expect, it} from 'vitest';
import {render, screen} from '@testing-library/react';
import {FilesList} from './FilesList';
import type {FileMeta} from '@/types/dataplayerTypes';

const files: FileMeta[] = [{
    dataPath: 'data.csv',
    filename: 'data.csv',
    size: '1.0 KB',
    hash: null,
    hash_type: '',
    isDir: false,
}];

const renderList = (source?: string | null) =>
    render(<FilesList files={files} isFilesLoading={false} error={null} source={source}/>);

describe('FilesList source label', () => {
    it('says a filedb listing comes from the harvested metadata', () => {
        renderList('filedb');
        expect(screen.getByText('File list from the harvested metadata')).toBeInTheDocument();
        expect(screen.getByText('data.csv')).toBeInTheDocument();
    });

    it('says a datahugger listing was fetched live from the repository', () => {
        renderList('datahugger');
        expect(screen.getByText('File list fetched live from the source repository')).toBeInTheDocument();
    });

    it('names a source it does not know as it is', () => {
        renderList('mock');
        expect(screen.getByText('File list from mock')).toBeInTheDocument();
    });

    it('shows no label when the coordinator does not say where the list came from', () => {
        renderList(null);
        expect(screen.queryByText(/^File list/)).not.toBeInTheDocument();
        expect(screen.getByText('data.csv')).toBeInTheDocument();
    });
});
