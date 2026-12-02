import {describe, expect, it} from 'vitest';
import {displayPath, displayPathSegments} from './filePaths';

describe('displayPathSegments', () => {
    it('drops the leading __ROOT__ of a datahugger path', () => {
        expect(displayPathSegments('__ROOT__/data/a.csv')).toEqual(['data', 'a.csv']);
    });

    it('leaves a filedb name as it is', () => {
        expect(displayPathSegments('README.docx')).toEqual(['README.docx']);
    });

    it('drops empty segments', () => {
        expect(displayPathSegments('/__ROOT__//data/a.csv')).toEqual(['data', 'a.csv']);
    });

    it('keeps __ROOT__ when it is not the first segment', () => {
        expect(displayPathSegments('data/__ROOT__/a.csv')).toEqual(['data', '__ROOT__', 'a.csv']);
    });

    it('keeps a path that is only __ROOT__', () => {
        expect(displayPathSegments('__ROOT__')).toEqual(['__ROOT__']);
    });
});

describe('displayPath', () => {
    it('joins the shown segments', () => {
        expect(displayPath('__ROOT__/data/a.csv')).toBe('data/a.csv');
    });
});
