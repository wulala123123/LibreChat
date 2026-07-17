import { FileInputMode, FileSources } from 'librechat-data-provider';
import type { IMongoFile } from '@librechat/data-schemas';
import type { ServerRequest } from '~/types';
import { extractFileContext } from './context';

const createFile = (overrides: Partial<IMongoFile> = {}) =>
  ({
    file_id: 'pdf-1',
    filename: 'report.pdf',
    type: 'application/pdf',
    source: FileSources.local,
    text: 'Fallback PDF text',
    ...overrides,
  }) as IMongoFile;

const createRequest = (fileTokenLimit = 1000) =>
  ({ body: { fileTokenLimit }, config: {} }) as ServerRequest;

const tokenCountFn = (text: string) => text.length;

it('keeps original-source PDF text dormant on the first attempt', async () => {
  await expect(
    extractFileContext({
      attachments: [createFile()],
      req: createRequest(),
      tokenCountFn,
    }),
  ).resolves.toBeUndefined();
});

it('formats original-source PDF text in text fallback mode', async () => {
  await expect(
    extractFileContext({
      attachments: [createFile()],
      req: createRequest(),
      tokenCountFn,
      fileInputMode: FileInputMode.TEXT_FALLBACK,
    }),
  ).resolves.toContain('# "report.pdf"\nFallback PDF text');
});

it('preserves text-source file context outside fallback mode', async () => {
  await expect(
    extractFileContext({
      attachments: [
        createFile({
          file_id: 'text-1',
          filename: 'notes.txt',
          type: 'text/plain',
          source: FileSources.text,
          text: 'Existing text context',
        }),
      ],
      req: createRequest(),
      tokenCountFn,
    }),
  ).resolves.toContain('# "notes.txt"\nExisting text context');
});

it('keeps non-PDF original-source text dormant in fallback mode', async () => {
  await expect(
    extractFileContext({
      attachments: [createFile({ filename: 'notes.docx', type: 'application/msword' })],
      req: createRequest(),
      tokenCountFn,
      fileInputMode: FileInputMode.TEXT_FALLBACK,
    }),
  ).resolves.toBeUndefined();
});

it('ignores an empty dormant PDF extract in fallback mode', async () => {
  await expect(
    extractFileContext({
      attachments: [createFile({ text: '   ' })],
      req: createRequest(),
      tokenCountFn,
      fileInputMode: FileInputMode.TEXT_FALLBACK,
    }),
  ).resolves.toBeUndefined();
});

it('applies the existing token limit to dormant PDF text', async () => {
  const result = await extractFileContext({
    attachments: [createFile()],
    req: createRequest(4),
    tokenCountFn,
    fileInputMode: FileInputMode.TEXT_FALLBACK,
  });

  expect(result).toContain('# "report.pdf"\nFal\n');
  expect(result).not.toContain('Fallback PDF text');
});
