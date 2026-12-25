import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { readProjectText } from '../src/io/project';

describe('プロジェクトファイルの読み込み', () => {
  const text = JSON.stringify({ app: '3DCAD', name: '筒の図' });
  it('ふつうの .3dcad', async () => expect(await readProjectText(new Blob([text]))).toBe(text));
  it('gzip で縮めた .3dcad', async () => expect(await readProjectText(new Blob([gzipSync(text)]))).toBe(text));
});
