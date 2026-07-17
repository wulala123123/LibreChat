import type { FileConfig } from 'librechat-data-provider';
import type { UploadOptionContext } from '../files';
import { AUTO_UPLOAD_RESOURCE, getAutoUploadRoute } from '../files';

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const fileConfig = {
  text: { supportedMimeTypes: [/^text\//] },
  ocr: { supportedMimeTypes: [/^application\/pdf$/, new RegExp(`^${DOCX}$`)] },
  stt: { supportedMimeTypes: [/^audio\//] },
} as FileConfig;

const context = (overrides: Partial<UploadOptionContext> = {}): UploadOptionContext => ({
  provider: 'openAI',
  endpoint: 'openAI',
  endpointType: 'openAI',
  useResponsesApi: true,
  fileSearchEnabled: true,
  codeEnabled: true,
  contextEnabled: true,
  fileSearchAllowedByAgent: true,
  codeAllowedByAgent: true,
  fileConfig,
  ...overrides,
});

const upload = (name: string, type: string) => new File(['body'], name, { type });

describe('getAutoUploadRoute', () => {
  it('exports the automatic upload resource identifier', () => {
    expect(AUTO_UPLOAD_RESOURCE).toBe('__auto_upload__');
  });

  test.each([
    ['photo.png', 'image/png', 'provider', false],
    ['report.pdf', 'application/pdf', 'provider', true],
    ['notes.docx', DOCX, 'context', false],
  ])('%s routes to %s', (name, type, kind, preparePdfFallback) => {
    expect(getAutoUploadRoute(upload(name, type), context())).toEqual({
      kind,
      preparePdfFallback,
    });
  });

  it('uses native audio when the provider supports it', () => {
    expect(
      getAutoUploadRoute(
        upload('clip.mp3', 'audio/mpeg'),
        context({ provider: 'google', endpoint: 'google', endpointType: 'google' }),
      ),
    ).toEqual({ kind: 'provider', preparePdfFallback: false });
  });

  it('uses extracted audio context when the provider does not support native audio', () => {
    expect(getAutoUploadRoute(upload('clip.mp3', 'audio/mpeg'), context())).toEqual({
      kind: 'context',
      preparePdfFallback: false,
    });
  });

  it('uses text directly for PDF when the provider cannot accept documents', () => {
    expect(
      getAutoUploadRoute(
        upload('report.pdf', 'application/pdf'),
        context({ provider: 'unknown', endpoint: 'unknown', endpointType: 'unknown' }),
      ),
    ).toEqual({ kind: 'context', preparePdfFallback: false });
  });

  it('keeps native PDF without preparing fallback when context is disabled', () => {
    expect(
      getAutoUploadRoute(
        upload('report.pdf', 'application/pdf'),
        context({ contextEnabled: false }),
      ),
    ).toEqual({ kind: 'provider', preparePdfFallback: false });
  });

  it('prefers extracted text for ordinary documents even on a permissive custom endpoint', () => {
    expect(
      getAutoUploadRoute(
        upload('notes.docx', DOCX),
        context({
          provider: 'Gateway',
          endpoint: 'Gateway',
          endpointType: 'custom',
          endpointSupportedMimeTypes: [/.*/],
        }),
      ),
    ).toEqual({ kind: 'context', preparePdfFallback: false });
  });

  it('rejects a type handled by neither route', () => {
    expect(
      getAutoUploadRoute(
        upload('archive.bin', 'application/octet-stream'),
        context({ contextEnabled: false }),
      ),
    ).toEqual({ kind: 'unsupported', preparePdfFallback: false });
  });
});
