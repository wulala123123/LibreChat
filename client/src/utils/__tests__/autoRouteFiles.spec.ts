import { supportedMimeTypes } from 'librechat-data-provider';
import type { FileConfig } from 'librechat-data-provider';
import type { AutoUploadRoute, UploadOptionContext } from '../files';
import { AUTO_UPLOAD_RESOURCE, getAutoUploadRoute } from '../files';

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const fileConfig = {
  endpoints: {},
  text: { supportedMimeTypes: [/^text\//] },
  ocr: { supportedMimeTypes: [/^application\/pdf$/, new RegExp(`^${DOCX}$`)] },
  stt: { supportedMimeTypes: [/^audio\//] },
} satisfies FileConfig;

type RouteCase = { name: string; type: string } & AutoUploadRoute;

const routeCases = [
  { name: 'photo.png', type: 'image/png', kind: 'provider', preparePdfFallback: false },
  { name: 'report.pdf', type: 'application/pdf', kind: 'provider', preparePdfFallback: true },
  { name: 'notes.docx', type: DOCX, kind: 'context', preparePdfFallback: false },
  { name: 'inferred.docx', type: '', kind: 'context', preparePdfFallback: false },
] satisfies RouteCase[];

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

  test.each(routeCases)('$name routes to $kind', ({ name, type, kind, preparePdfFallback }) => {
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

  it('keeps an endpoint-allowed image on the provider route', () => {
    expect(
      getAutoUploadRoute(
        upload('photo.png', 'image/png'),
        context({ endpointSupportedMimeTypes: [/^image\/png$/] }),
      ),
    ).toEqual({ kind: 'provider', preparePdfFallback: false });
  });

  it('keeps an endpoint-allowed PDF on the provider route', () => {
    expect(
      getAutoUploadRoute(
        upload('report.pdf', 'application/pdf'),
        context({ endpointSupportedMimeTypes: [/^application\/pdf$/] }),
      ),
    ).toEqual({ kind: 'provider', preparePdfFallback: true });
  });

  it('does not let the built-in endpoint MIME list change provider capabilities', () => {
    expect(
      getAutoUploadRoute(
        upload('report.pdf', 'application/pdf'),
        context({ endpointSupportedMimeTypes: supportedMimeTypes }),
      ),
    ).toEqual({ kind: 'provider', preparePdfFallback: true });
    expect(
      getAutoUploadRoute(
        upload('notes.docx', DOCX),
        context({
          contextEnabled: false,
          endpointSupportedMimeTypes: supportedMimeTypes,
        }),
      ),
    ).toEqual({ kind: 'unsupported', preparePdfFallback: false });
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

  it('falls back to provider for a permissive custom endpoint when context is disabled', () => {
    expect(
      getAutoUploadRoute(
        upload('notes.docx', DOCX),
        context({
          provider: 'Gateway',
          endpoint: 'Gateway',
          endpointType: 'custom',
          contextEnabled: false,
          endpointSupportedMimeTypes: [/.*/],
        }),
      ),
    ).toEqual({ kind: 'provider', preparePdfFallback: false });
  });

  it('rejects a type handled by neither route', () => {
    expect(
      getAutoUploadRoute(
        upload('archive.bin', 'application/octet-stream'),
        context({ contextEnabled: false }),
      ),
    ).toEqual({ kind: 'unsupported', preparePdfFallback: false });
  });

  it('rejects an unknown extension when the browser provides no MIME type', () => {
    expect(getAutoUploadRoute(upload('archive.unknown', ''), context())).toEqual({
      kind: 'unsupported',
      preparePdfFallback: false,
    });
  });
});
