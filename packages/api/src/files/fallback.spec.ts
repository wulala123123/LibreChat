import { ErrorTypes, FileInputMode, FileSources } from 'librechat-data-provider';
import type { IMongoFile } from '@librechat/data-schemas';
import { FileInputUnsupportedError, normalizeFileInputUnsupportedError } from './fallback';

const createFile = (overrides: Partial<IMongoFile> = {}): IMongoFile =>
  ({
    file_id: 'pdf-1',
    filename: 'report.pdf',
    type: 'application/pdf',
    source: FileSources.local,
    text: 'Fallback PDF text',
    ...overrides,
  }) as IMongoFile;

const hybridPdf = createFile();

const classify = (
  error: unknown,
  overrides: {
    attachments?: IMongoFile[];
    assistantOutputSeen?: boolean;
    fileInputMode?: FileInputMode;
  } = {},
) =>
  normalizeFileInputUnsupportedError({
    error,
    attachments: [hybridPdf],
    assistantOutputSeen: false,
    ...overrides,
  });

describe('normalizeFileInputUnsupportedError', () => {
  test.each([400, 415, 422])(
    'accepts a nested structured file rejection with status %s',
    (status) => {
      const result = classify({
        response: {
          status,
          data: { error: { code: 'unsupported_file', message: 'provider detail' } },
        },
      });

      expect(result).toBeInstanceOf(FileInputUnsupportedError);
      expect(JSON.parse(result?.message ?? '{}')).toEqual({
        code: ErrorTypes.FILE_INPUT_UNSUPPORTED,
        status,
        filenames: ['report.pdf'],
      });
    },
  );

  test.each([
    ['top-level code', { response: { status: 400 }, code: 'UNSUPPORTED_FILE_TYPE' }],
    ['nested error code', { status: '415', error: { code: 'invalid_file' } }],
    ['cause code', { statusCode: 422, cause: { code: 'invalid_file_type' } }],
    ['response data code', { response: { status: '400', data: { code: 'invalid_input_file' } } }],
    [
      'response data error code',
      { response: { status: 415, data: { error: { code: 'file_input_unsupported' } } } },
    ],
  ])('accepts an eligible %s', (_description, error) => {
    expect(classify(error)).not.toBeNull();
  });

  it('accepts a strict top-level message fallback when structured code is absent', () => {
    expect(
      classify({ status: 400, message: 'Unknown parameter: input_file.file_data' }),
    ).not.toBeNull();
  });

  it('accepts string error and response data message shapes', () => {
    expect(classify({ status: 400, error: 'Document content is not allowed' })).not.toBeNull();
    expect(classify({ response: { status: 422, data: 'Unrecognized PDF upload' } })).not.toBeNull();
  });

  test.each([401, 403, 408, 409, 429, 500])(
    'rejects an explicit file rejection with ineligible status %s',
    (status) => {
      expect(classify({ status, code: 'unsupported_file' })).toBeNull();
    },
  );

  it('uses response status before top-level status fields', () => {
    expect(
      classify({
        response: { status: 500 },
        status: 400,
        statusCode: 415,
        code: 'unsupported_file',
      }),
    ).toBeNull();
  });

  test.each([
    ['generic', { status: 400, code: 'invalid_request_error', message: 'invalid request' }],
    ['network', { code: 'ECONNRESET', message: 'network failure' }],
    ['timeout', { code: 'ETIMEDOUT', message: 'request timeout' }],
    ['abort', { name: 'AbortError', message: 'request aborted' }],
  ])('rejects a %s error', (_description, error) => {
    expect(classify(error)).toBeNull();
  });

  test.each([
    ['reset', { status: 400, code: 'ECONNRESET', message: 'input_file is not supported' }],
    ['timeout', { status: 415, code: 'ETIMEDOUT', error: { code: 'unsupported_file' } }],
    [
      'abort',
      {
        name: 'AbortError',
        response: { status: 422, data: { error: { code: 'unsupported_file' } } },
      },
    ],
    ['network message', { status: 400, message: 'Network failure: input_file is not supported' }],
    ['timeout name', { name: 'TimeoutError', status: 415, error: { code: 'unsupported_file' } }],
    ['abort message', { status: 422, message: 'Request aborted: PDF upload is not allowed' }],
  ])('does not override a transport-level %s signal', (_description, error) => {
    expect(classify(error)).toBeNull();
  });

  test.each([
    ['ERR_NETWORK', 400],
    ['ERR_CANCELED', 415],
    ['ECONNREFUSED', 422],
    ['ENOTFOUND', 400],
    ['EAI_AGAIN', 415],
    ['ERR_ABORTED', 422],
  ])('rejects transport code %s despite nested file rejection', (code, status) => {
    expect(classify({ status, code, error: { code: 'unsupported_file' } })).toBeNull();
  });

  it('does not treat an Axios bad-request wrapper as a transport failure', () => {
    expect(
      classify({ status: 400, code: 'ERR_BAD_REQUEST', error: { code: 'unsupported_file' } }),
    ).not.toBeNull();
  });

  test.each([
    [
      'top-level network cause',
      { status: 400, cause: 'Network failure', error: { code: 'unsupported_file' } },
    ],
    [
      'nested abort cause',
      { status: 415, error: { code: 'unsupported_file', cause: 'Request aborted' } },
    ],
    [
      'response timeout cause',
      {
        response: {
          status: 422,
          data: { error: { code: 'unsupported_file', cause: 'Request timeout' } },
        },
      },
    ],
  ])('rejects a %s', (_description, error) => {
    expect(classify(error)).toBeNull();
  });

  it('requires both file and rejection semantics for message fallback', () => {
    expect(classify({ status: 400, message: 'Unknown parameter' })).toBeNull();
    expect(classify({ status: 400, message: 'PDF content received' })).toBeNull();
  });

  it('rejects when assistant output has already been observed', () => {
    expect(
      classify({ status: 400, code: 'unsupported_file' }, { assistantOutputSeen: true }),
    ).toBeNull();
  });

  it('rejects a request already using text fallback', () => {
    expect(
      classify(
        { status: 400, code: 'unsupported_file' },
        { fileInputMode: FileInputMode.TEXT_FALLBACK },
      ),
    ).toBeNull();
  });

  test.each([
    ['no attachments', []],
    ['no PDF', [createFile({ filename: 'image.png', type: 'image/png' })]],
    ['text-source PDF', [createFile({ source: FileSources.text })]],
    ['empty PDF text', [createFile({ text: '   ' })]],
  ])('rejects attachments with %s', (_description, attachments) => {
    expect(classify({ status: 400, code: 'unsupported_file' }, { attachments })).toBeNull();
  });

  it('accepts an original-source PDF when source is absent', () => {
    expect(
      classify(
        { status: 400, code: 'unsupported_file' },
        { attachments: [createFile({ source: undefined })] },
      ),
    ).not.toBeNull();
  });

  it('lists only PDFs with usable fallback text from mixed attachments', () => {
    const result = classify(
      {
        status: 422,
        code: 'invalid_file_type',
        message: 'provider-secret-key',
        stack: 'provider-secret-stack',
      },
      {
        attachments: [
          createFile({ text: 'CONFIDENTIAL_PDF_TEXT' }),
          createFile({ file_id: 'pdf-2', filename: 'appendix.pdf', source: FileSources.s3 }),
          createFile({ file_id: 'text-pdf', filename: 'parsed.pdf', source: FileSources.text }),
          createFile({ file_id: 'blank-pdf', filename: 'blank.pdf', text: ' ' }),
          createFile({ file_id: 'image-1', filename: 'image.png', type: 'image/png' }),
        ],
      },
    );

    expect(result?.filenames).toEqual(['report.pdf', 'appendix.pdf']);
    expect(result?.message).toBe(
      JSON.stringify({
        code: ErrorTypes.FILE_INPUT_UNSUPPORTED,
        status: 422,
        filenames: ['report.pdf', 'appendix.pdf'],
      }),
    );
    expect(result?.message).not.toContain('CONFIDENTIAL_PDF_TEXT');
    expect(result?.message).not.toContain('provider-secret-key');
    expect(result?.stack).not.toContain('provider-secret-stack');
  });
});

describe('FileInputUnsupportedError', () => {
  it('exposes stable fields without retaining provider content', () => {
    const error = new FileInputUnsupportedError(415, ['report.pdf']);

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('FileInputUnsupportedError');
    expect(error.code).toBe(ErrorTypes.FILE_INPUT_UNSUPPORTED);
    expect(error.status).toBe(415);
    expect(error.filenames).toEqual(['report.pdf']);
    expect(error.message).toBe(
      JSON.stringify({
        code: ErrorTypes.FILE_INPUT_UNSUPPORTED,
        status: 415,
        filenames: ['report.pdf'],
      }),
    );
  });
});
