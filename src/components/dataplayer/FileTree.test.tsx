import {describe, expect, it} from 'vitest';
import {render, screen} from '@testing-library/react';
import {FileTree} from './FileTree';
import type {FileMeta} from '@/types/dataplayerTypes';

const file = (dataPath: string): FileMeta => ({
    dataPath,
    filename: dataPath,
    size: '1.0 KB',
    hash: null,
    hash_type: '',
    isDir: false,
});

describe('FileTree', () => {
    it('shows a datahugger listing without a __ROOT__ folder', () => {
        render(<FileTree files={[file('__ROOT__/data/a.csv'), file('__ROOT__/README.md')]}/>);

        expect(screen.queryByText('__ROOT__')).not.toBeInTheDocument();
        // top-level folders start expanded, so the nested file is listed too
        expect(screen.getByRole('button', {name: /data/})).toBeInTheDocument();
        expect(screen.getByText('a.csv')).toBeInTheDocument();
        expect(screen.getByText('README.md')).toBeInTheDocument();
    });

    it('lists filedb names flat', () => {
        render(<FileTree files={[file('README.docx'), file('flex1v1.R')]}/>);

        expect(screen.queryAllByRole('button')).toHaveLength(0);
        expect(screen.getByText('README.docx')).toBeInTheDocument();
        expect(screen.getByText('flex1v1.R')).toBeInTheDocument();
    });
});
