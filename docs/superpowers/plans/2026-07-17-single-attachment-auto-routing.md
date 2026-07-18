# Single Attachment Auto-Routing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the provider/text attachment pair with one upload action that routes every selected file independently, preserves native PDF input when possible, and retries one rejected PDF turn with stored extracted text.

**Architecture:** A pure client classifier decides `provider`, `context`, or `unsupported` per file and marks native PDFs that need prepared fallback text, while the existing File Search, Code Environment, and SharePoint routes remain explicit. Hybrid PDFs keep their original storage source and add dormant `File.text`; shared backend attachment processing activates that text only for a request-scoped `text_fallback` mode. A strict backend classifier emits `FILE_INPUT_UNSUPPORTED`, and one shared client coordinator starts at most one retry for both ordinary and resumable SSE before any assistant content appears.

**Tech Stack:** TypeScript, React, Recoil, Jest, Express, MongoDB/Mongoose, LibreChat file services, SSE.js, Docker Compose

---

## File Map

**Create**

- `client/src/utils/__tests__/autoRouteFiles.spec.ts`: pure per-file routing matrix.
- `packages/data-provider/src/createPayload.spec.ts`: request-scoped fallback payload coverage.
- `packages/api/src/files/context.spec.ts`: dormant/native versus active/fallback text coverage.
- `packages/api/src/files/fallback.ts`: upstream file-input error normalization.
- `packages/api/src/files/fallback.spec.ts`: strict status/code/message classifier matrix.
- `client/src/hooks/SSE/fileFallback.ts`: shared retry parser/coordinator used by both SSE implementations.
- `client/src/hooks/SSE/__tests__/fileFallback.spec.ts`: retry, toast, duplicate, and loop guards.
- `client/src/hooks/SSE/__tests__/useSSE.spec.tsx`: ordinary SSE fallback integration.

**Modify**

- `client/src/utils/files.ts`: expose the auto marker and pure classifier; validate mixed selections per route.
- `client/src/common/types.ts`: carry the internal PDF fallback preparation bit on `ExtendedFile`.
- `client/src/hooks/Files/useFileHandling.ts`: assign route metadata per file and send the PDF fallback upload marker.
- `client/src/hooks/Files/__tests__/useFileHandling.test.ts`: verify mixed image/PDF/DOCX form bodies.
- `client/src/components/Chat/Input/Files/AttachFileMenu.tsx`: one local upload item and a union accept filter.
- `client/src/components/Chat/Input/Files/__tests__/AttachFileMenu.spec.tsx`: menu, filter, and preserved tool entries.
- `api/server/services/Files/process.js`: save PDF parser output beside the original file record.
- `api/server/services/Files/process.spec.js`: dual representation and parser-failure behavior.
- `packages/data-provider/src/config.ts`: define `FileInputMode` and add `FILE_INPUT_UNSUPPORTED` to the client-facing error enum.
- `packages/data-provider/src/types.ts`: add request-scoped retry fields typed with `FileInputMode`.
- `packages/data-provider/src/createPayload.ts`: send the retry fields to the backend.
- `packages/api/src/files/context.ts`: activate original-source PDF text only in fallback mode.
- `packages/api/src/files/index.ts`: export the strict classifier.
- `api/app/clients/BaseClient.js`: skip native PDF blocks and inject token-limited fallback text in fallback mode.
- `api/app/clients/specs/BaseClient.test.js`: native/fallback and mixed PDF/image attachment coverage.
- `api/server/controllers/agents/client.js`: normalize eligible upstream errors before generic error content is created.
- `api/server/controllers/agents/client.test.js`: Agent error propagation and output guard coverage.
- `client/src/hooks/SSE/useSSE.ts`: ordinary SSE output tracking and coordinator call.
- `client/src/hooks/SSE/useResumableSSE.ts`: start-request and stream-error coordinator calls.
- `client/src/hooks/SSE/__tests__/useResumableSSE.spec.ts`: resumable one-shot retry and terminal-state coverage.
- `deploy/librechat-custom/Containerfile`: overlay the changed legacy backend files.
- `deploy/librechat-custom/compose.cloud.yml`: select immutable image `librechat-custom:v0.8.7-4`.

No database migration is required. The existing optional `File.text` and `File.textFormat` fields are reused, and this feature does not mutate user documents, so auth user cache invalidation is not applicable.

### Task 1: Add the Pure Per-File Classifier

**Files:**

- Modify: `client/src/utils/files.ts`
- Create: `client/src/utils/__tests__/autoRouteFiles.spec.ts`

- [ ] **Step 1: Write the failing routing matrix**

```ts
import type { FileConfig } from 'librechat-data-provider';
import { AUTO_UPLOAD_RESOURCE, getAutoUploadRoute, type UploadOptionContext } from '../files';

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
  expect(AUTO_UPLOAD_RESOURCE).toBe('__auto_upload__');

  test.each([
    ['photo.png', 'image/png', 'provider', false],
    ['report.pdf', 'application/pdf', 'provider', true],
    ['notes.docx', DOCX, 'context', false],
    ['clip.mp3', 'audio/mpeg', 'provider', false],
  ])('%s routes to %s', (name, type, kind, preparePdfFallback) => {
    expect(getAutoUploadRoute(upload(name, type), context())).toEqual({
      kind,
      preparePdfFallback,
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
```

- [ ] **Step 2: Run the focused test and confirm RED**

Run:

```powershell
cd client
npx jest src/utils/__tests__/autoRouteFiles.spec.ts --runInBand
```

Expected: FAIL because `AUTO_UPLOAD_RESOURCE` and `getAutoUploadRoute` are not exported.

- [ ] **Step 3: Add the minimal classifier beside the existing upload-option predicates**

```ts
export const AUTO_UPLOAD_RESOURCE = '__auto_upload__' as const;

export type AutoUploadRoute =
  | { kind: 'provider'; preparePdfFallback: boolean }
  | { kind: 'context'; preparePdfFallback: false }
  | { kind: 'unsupported'; preparePdfFallback: false };

export const getAutoUploadRoute = (
  file: Pick<File, 'name' | 'type'>,
  ctx: UploadOptionContext,
): AutoUploadRoute => {
  const type = inferMimeType(file.name, file.type);
  if (!type) {
    return { kind: 'unsupported', preparePdfFallback: false };
  }

  const providerSupported = isProviderAttachType(type, ctx);
  const contextSupported = ctx.contextEnabled && isContextType(type, ctx.fileConfig);
  const isNativeMedia =
    type.startsWith('image/') || type.startsWith('audio/') || type.startsWith('video/');

  if (isNativeMedia && providerSupported) {
    return { kind: 'provider', preparePdfFallback: false };
  }
  if (type === 'application/pdf' && providerSupported) {
    return { kind: 'provider', preparePdfFallback: contextSupported };
  }
  if (contextSupported) {
    return { kind: 'context', preparePdfFallback: false };
  }
  if (providerSupported) {
    return { kind: 'provider', preparePdfFallback: false };
  }
  return { kind: 'unsupported', preparePdfFallback: false };
};
```

- [ ] **Step 4: Run the focused test and confirm GREEN**

Run:

```powershell
cd client
npx jest src/utils/__tests__/autoRouteFiles.spec.ts --runInBand
```

Expected: PASS with all provider/context capability combinations covered.

- [ ] **Step 5: Commit the classifier**

```powershell
git add client/src/utils/files.ts client/src/utils/__tests__/autoRouteFiles.spec.ts
git commit -m "feat: classify automatic attachment routes"
```

### Task 2: Replace the Local Menu Pair and Route Mixed Selections

**Files:**

- Modify: `client/src/common/types.ts`
- Modify: `client/src/utils/files.ts`
- Modify: `client/src/hooks/Files/useFileHandling.ts`
- Modify: `client/src/hooks/Files/__tests__/useFileHandling.test.ts`
- Modify: `client/src/components/Chat/Input/Files/AttachFileMenu.tsx`
- Modify: `client/src/components/Chat/Input/Files/__tests__/AttachFileMenu.spec.tsx`

- [ ] **Step 1: Write failing menu tests for one primary action and preserved explicit tools**

Add `com_ui_upload_files: 'Upload files'` to the test translation map, enable context, File Search, and Code Environment, then assert:

```tsx
it('shows one local upload action and keeps explicit tool destinations', () => {
  setupMocks({ provider: EModelEndpoint.openAI });
  mockUseAgentCapabilities.mockReturnValue({
    contextEnabled: true,
    fileSearchEnabled: true,
    codeEnabled: true,
  });
  mockUseAgentToolPermissions.mockReturnValue({
    provider: EModelEndpoint.openAI,
    fileSearchAllowedByAgent: true,
    codeAllowedByAgent: true,
  });

  renderMenu({ endpointType: EModelEndpoint.openAI, useResponsesApi: true });
  openMenu();

  expect(screen.getByText('Upload files')).toBeInTheDocument();
  expect(screen.queryByText('Upload to Provider')).not.toBeInTheDocument();
  expect(screen.queryByText('Upload as Text')).not.toBeInTheDocument();
  expect(screen.getByText('Upload for File Search')).toBeInTheDocument();
  expect(screen.getByText('Upload to Code Environment')).toBeInTheDocument();
});

it('passes the internal auto marker when the unified input changes', () => {
  const handleFileChange = jest.fn();
  setupMocks({ provider: EModelEndpoint.openAI });
  mockUseAgentCapabilities.mockReturnValue({
    contextEnabled: true,
    fileSearchEnabled: false,
    codeEnabled: false,
  });
  mockUseFileHandlingNoChatContext.mockReturnValue({ handleFileChange });

  renderMenu({ endpointType: EModelEndpoint.openAI, useResponsesApi: true });
  openMenu();
  fireEvent.click(screen.getByText('Upload files'));
  fireEvent.change(screen.getByTestId('file-input'), {
    target: { files: [new File(['x'], 'report.pdf', { type: 'application/pdf' })] },
  });

  expect(handleFileChange).toHaveBeenCalledWith(expect.any(Object), AUTO_UPLOAD_RESOURCE);
});
```

Also retain the existing SharePoint tests unchanged so its remote-file routing is not altered.

- [ ] **Step 2: Write the failing mixed-selection upload test**

```ts
it('routes image, PDF, and DOCX independently in one automatic selection', async () => {
  const image = new File(['image'], 'photo.png', { type: 'image/png' });
  const pdf = new File(['pdf'], 'report.pdf', { type: 'application/pdf' });
  const docx = new File(['docx'], 'notes.docx', {
    type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  });

  const useFileHandling = await loadHook();
  const { result } = renderHook(() =>
    useFileHandling({
      autoRouteContext: {
        provider: 'openAI',
        useResponsesApi: true,
        contextEnabled: true,
      },
    }),
  );

  await act(async () => {
    await result.current.handleFiles([image, pdf, docx], AUTO_UPLOAD_RESOURCE);
  });

  const forms = mockMutate.mock.calls.map(([form]) => form as FormData);
  expect(forms).toHaveLength(3);
  expect(forms[0].get('tool_resource')).toBeNull();
  expect(forms[0].get('file_fallback')).toBeNull();
  expect(forms[1].get('tool_resource')).toBeNull();
  expect(forms[1].get('file_fallback')).toBe('text');
  expect(forms[2].get('tool_resource')).toBe(EToolResources.context);
  expect(forms[2].get('file_fallback')).toBeNull();
});
```

- [ ] **Step 3: Run both tests and confirm RED**

Run:

```powershell
cd client
npx jest src/components/Chat/Input/Files/__tests__/AttachFileMenu.spec.tsx src/hooks/Files/__tests__/useFileHandling.test.ts --runInBand
```

Expected: FAIL because the menu still exposes two actions and automatic per-file metadata is not produced.

- [ ] **Step 4: Add the internal file metadata and per-file validation hook**

Add this property immediately after `tool_resource?: string` in `ExtendedFile`:

```ts
preparePdfFallback?: boolean;
```

Extend `validateFiles` with a resolver so the MIME allowlist is selected per file:

```ts
resolveToolResource?: (file: File) => string | undefined;
```

Inside its file loop use:

```ts
const resolvedToolResource = resolveToolResource?.(originalFile) ?? toolResource;
let mimeTypesToCheck = supportedMimeTypes;
if (resolvedToolResource === EToolResources.context) {
  mimeTypesToCheck = [
    ...(fileConfig?.text?.supportedMimeTypes || []),
    ...(fileConfig?.ocr?.supportedMimeTypes || []),
    ...(fileConfig?.stt?.supportedMimeTypes || []),
  ];
}
```

- [ ] **Step 5: Implement per-file routing in the upload hook**

Add this alias above `UseFileHandling`:

```ts
type AutoRouteContext = Pick<
  UploadOptionContext,
  'provider' | 'useResponsesApi' | 'contextEnabled'
>;
```

Add this property after `endpointTypeOverride` in `UseFileHandling`:

```ts
autoRouteContext?: AutoRouteContext;
```

Build the existing `UploadOptionContext` from the hook's resolved endpoint/file config and resolve every file before processing:

```ts
const endpointFileConfig = getEndpointFileConfig({
  endpoint,
  fileConfig,
  endpointType,
});

const resolveAutoRoute = (file: File) =>
  getAutoUploadRoute(file, {
    provider: params?.autoRouteContext?.provider,
    useResponsesApi: params?.autoRouteContext?.useResponsesApi,
    contextEnabled: params?.autoRouteContext?.contextEnabled ?? false,
    endpoint,
    endpointType,
    fileConfig,
    endpointSupportedMimeTypes: endpointFileConfig.supportedMimeTypes,
    fileSearchEnabled: false,
    codeEnabled: false,
    fileSearchAllowedByAgent: false,
    codeAllowedByAgent: false,
  });
```

Before validation, reject any `unsupported` route and otherwise supply a per-file context resolver:

```ts
const isAutoUpload = _toolResource === AUTO_UPLOAD_RESOURCE;
if (isAutoUpload && fileList.some((file) => resolveAutoRoute(file).kind === 'unsupported')) {
  setError('com_error_files_validation');
  setFilesLoading(false);
  return;
}

const resolveToolResource = isAutoUpload
  ? (file: File) => (resolveAutoRoute(file).kind === 'context' ? EToolResources.context : undefined)
  : undefined;

filesAreValid = validateFiles({
  files,
  fileList,
  setError,
  fileConfig,
  endpointFileConfig,
  toolResource: isAutoUpload ? undefined : _toolResource,
  resolveToolResource,
});
```

While creating each `ExtendedFile`, assign:

```ts
const route = _toolResource === AUTO_UPLOAD_RESOURCE ? resolveAutoRoute(originalFile) : undefined;

if (route?.kind === 'context') {
  initialExtendedFile.tool_resource = EToolResources.context;
} else if (_toolResource && _toolResource !== AUTO_UPLOAD_RESOURCE) {
  initialExtendedFile.tool_resource = _toolResource;
}
initialExtendedFile.preparePdfFallback = route?.preparePdfFallback || undefined;
```

In `startUpload`, append only the server-facing PDF marker:

```ts
if (extendedFile.preparePdfFallback === true) {
  formData.append('file_fallback', 'text');
}
```

The `AUTO_UPLOAD_RESOURCE` value must never be assigned to `tool_resource` or appended to `FormData`.

- [ ] **Step 6: Replace only the local provider/context pair with one item**

Pass the classifier context into `useFileHandlingNoChatContext`:

```tsx
const { handleFileChange } = useFileHandlingNoChatContext(
  {
    autoRouteContext: {
      provider: provider || endpoint,
      useResponsesApi,
      contextEnabled: capabilities.contextEnabled,
    },
  },
  { files, setFiles, setFilesLoading, conversation },
);
```

Create the local item with the existing localization key:

```tsx
const createExplicitToolItems = (
  onAction: (fileType?: FileUploadType) => void,
): MenuItemProps[] => {
  const items: MenuItemProps[] = [];
  if (capabilities.fileSearchEnabled && fileSearchAllowedByAgent) {
    items.push({
      label: localize('com_ui_upload_file_search'),
      onClick: () => {
        toolResourceRef.current = EToolResources.file_search;
        setEphemeralAgent((prev) => ({ ...prev, [EToolResources.file_search]: true }));
        onAction();
      },
      icon: <FileSearch className="icon-md" />,
    });
  }
  if (capabilities.codeEnabled && codeAllowedByAgent) {
    items.push({
      label: localize('com_ui_upload_code_environment'),
      onClick: () => {
        toolResourceRef.current = EToolResources.execute_code;
        setEphemeralAgent((prev) => ({ ...prev, [EToolResources.execute_code]: true }));
        onAction();
      },
      icon: <TerminalSquareIcon className="icon-md" />,
    });
  }
  return items;
};

const localItems: MenuItemProps[] = [
  {
    label: localize('com_ui_upload_files'),
    onClick: () => {
      toolResourceRef.current = AUTO_UPLOAD_RESOURCE;
      handleUploadClick(resolveProviderFileType(), autoAccept);
    },
    icon: <FileUpIcon className="icon-md" />,
  },
  ...createExplicitToolItems(handleUploadClick),
];
```

Keep the current provider/context subitems when `createMenuItems` is used for SharePoint so SharePoint behavior is unchanged.

Load the merged parser configuration in `AttachFileMenu`:

```ts
const { data: fileConfig = null } = useGetFileConfig({
  select: (data) => mergeFileConfig(data),
});
```

Extract the current provider decision and accept fallback into these complete helpers:

```ts
const defaultAccept: Record<FileUploadType, string> = {
  image: 'image/*,.heif,.heic',
  document: '.pdf,application/pdf',
  image_document: 'image/*,.heif,.heic,.pdf,application/pdf',
  image_document_extended: `image/*,.heif,.heic,${bedrockDocumentExtensions}`,
  image_document_video_audio: 'image/*,.heif,.heic,.pdf,application/pdf,video/*,audio/*',
};

const resolveProviderFileType = (): FileUploadType => {
  if (currentProvider === Providers.GOOGLE || currentProvider === Providers.OPENROUTER) {
    return 'image_document_video_audio';
  }
  if (currentProvider === Providers.BEDROCK || endpointType === EModelEndpoint.bedrock) {
    return 'image_document_extended';
  }
  if (
    isDocumentSupportedProvider(endpointType) ||
    isDocumentSupportedProvider(currentProvider) ||
    isAzureWithResponsesApi
  ) {
    return 'image_document';
  }
  return 'image';
};

const getProviderAccept = (fileType: FileUploadType): string =>
  getConfiguredMimeAccept(endpointFileConfig?.supportedMimeTypes, fileTypeCapabilities[fileType]) ??
  defaultAccept[fileType];

const mergeAcceptTokens = (...values: string[]): string => {
  if (values.some((value) => value === '')) return '';
  const tokens = new Set<string>();
  values.forEach((value) =>
    value
      .split(',')
      .filter(Boolean)
      .forEach((token) => tokens.add(token)),
  );
  return Array.from(tokens).join(',');
};
```

Build the local picker's `accept` value as the token union:

```ts
const providerAccept = getProviderAccept(resolveProviderFileType());
const contextTypes = [
  ...(fileConfig?.text?.supportedMimeTypes ?? []),
  ...(fileConfig?.ocr?.supportedMimeTypes ?? []),
  ...(fileConfig?.stt?.supportedMimeTypes ?? []),
];
const contextAccept = capabilities.contextEnabled
  ? getConfiguredMimeAccept(contextTypes, {
      categories: ['image', 'document', 'audio'],
    })
  : undefined;
const autoAccept = capabilities.contextEnabled
  ? mergeAcceptTokens(providerAccept, contextAccept ?? '')
  : providerAccept;
```

Change `handleUploadClick` so an explicit union filter can override its normal provider filter:

```ts
const handleUploadClick = useCallback(
  (fileType?: FileUploadType, acceptOverride?: string) => {
    if (!inputRef.current) return;
    inputRef.current.value = '';
    inputRef.current.accept = acceptOverride ?? (fileType ? getProviderAccept(fileType) : '');
    inputRef.current.click();
    inputRef.current.accept = '';
  },
  [endpointFileConfig?.supportedMimeTypes],
);
```

`mergeAcceptTokens` must preserve first-seen order, remove duplicates, and return `''` if a configured route cannot be represented safely; backend validation remains authoritative.

- [ ] **Step 7: Run the frontend tests and typecheck**

Run:

```powershell
cd client
npx jest src/utils/__tests__/autoRouteFiles.spec.ts src/components/Chat/Input/Files/__tests__/AttachFileMenu.spec.tsx src/hooks/Files/__tests__/useFileHandling.test.ts --runInBand
npm run typecheck
```

Expected: all tests PASS and TypeScript reports no errors. Confirm the mixed call order remains image, PDF, DOCX.

- [ ] **Step 8: Commit the unified local upload flow**

```powershell
git add client/src/common/types.ts client/src/utils/files.ts client/src/hooks/Files/useFileHandling.ts client/src/hooks/Files/__tests__/useFileHandling.test.ts client/src/components/Chat/Input/Files/AttachFileMenu.tsx client/src/components/Chat/Input/Files/__tests__/AttachFileMenu.spec.tsx
git commit -m "feat: unify automatic chat attachments"
```

### Task 3: Persist Original PDF and Dormant Text Together

**Files:**

- Modify: `api/server/services/Files/process.js`
- Modify: `api/server/services/Files/process.spec.js`

- [ ] **Step 1: Write failing tests for successful and failed PDF extraction**

Add this member to the partial `@librechat/api` mock and import it from that package:

```js
parseDocument: jest.fn(),
```

```js
const { parseDocument } = require('@librechat/api');
```

Then add:

```js
describe('hybrid PDF message attachments', () => {
  test('persists original storage metadata and fallback text on one file record', async () => {
    setupStoredFileUpload({
      bytes: 1024,
      filename: 'report.pdf',
      filepath: '/uploads/report.pdf',
    });
    parseDocument.mockResolvedValue({ text: 'Quarterly report', bytes: 16 });
    const req = makeReq({
      mimetype: PDF_MIME,
      body: { message_file: 'true', file_fallback: 'text' },
    });
    req.file.originalname = 'report.pdf';

    await processAgentFileUpload({
      req,
      res: mockRes,
      metadata: {
        message_file: 'true',
        file_fallback: 'text',
        file_id: 'pdf-1',
      },
    });

    expect(db.createFile).toHaveBeenCalledTimes(1);
    expect(db.createFile).toHaveBeenCalledWith(
      expect.objectContaining({
        file_id: 'pdf-1',
        type: PDF_MIME,
        filepath: '/uploads/report.pdf',
        source: 'local',
        text: 'Quarterly report',
        textFormat: 'text',
      }),
      true,
    );
  });

  test('keeps a valid native PDF when text extraction fails', async () => {
    setupStoredFileUpload({ filename: 'scan.pdf', filepath: '/uploads/scan.pdf' });
    parseDocument.mockRejectedValue(new Error('No text found in document'));
    const req = makeReq({
      mimetype: PDF_MIME,
      body: { message_file: 'true', file_fallback: 'text' },
    });
    req.file.originalname = 'scan.pdf';

    await processAgentFileUpload({
      req,
      res: mockRes,
      metadata: {
        message_file: 'true',
        file_fallback: 'text',
        file_id: 'pdf-2',
      },
    });

    const saved = db.createFile.mock.calls[0][0];
    expect(saved.source).toBe('local');
    expect(saved.text).toBeUndefined();
    expect(saved.textFormat).toBeUndefined();
    expect(mockRes.status).toHaveBeenCalledWith(200);
  });

  test('does not persist fallback text above the 15MB extracted-text limit', async () => {
    setupStoredFileUpload({ filename: 'dense.pdf', filepath: '/uploads/dense.pdf' });
    parseDocument.mockResolvedValue({ text: 'dense text', bytes: 15 * megabyte + 1 });
    const req = makeReq({
      mimetype: PDF_MIME,
      body: { message_file: 'true', file_fallback: 'text' },
    });
    req.file.originalname = 'dense.pdf';

    await processAgentFileUpload({
      req,
      res: mockRes,
      metadata: {
        message_file: 'true',
        file_fallback: 'text',
        file_id: 'pdf-3',
      },
    });

    const saved = db.createFile.mock.calls[0][0];
    expect(saved.source).toBe('local');
    expect(saved.text).toBeUndefined();
    expect(mockRes.status).toHaveBeenCalledWith(200);
  });
});
```

Add `megabyte` to the test's existing `librechat-data-provider` destructuring import.

- [ ] **Step 2: Run the service test and confirm RED**

Run:

```powershell
cd api
npx jest server/services/Files/process.spec.js --runInBand
```

Expected: FAIL because `parseDocument` is not called and no dormant text is stored.

- [ ] **Step 3: Reuse the TypeScript document parser in the thin legacy service**

Import `parseDocument` from `@librechat/api`. Before `fileInfo` is assembled, add:

```js
let pdfFallback;
const shouldPreparePdfFallback =
  metadata.file_fallback === 'text' &&
  messageAttachment === true &&
  file.mimetype === 'application/pdf';

if (shouldPreparePdfFallback) {
  try {
    const parsed = await parseDocument({ file });
    const fallbackBytes = parsed.bytes ?? Buffer.byteLength(parsed.text ?? '', 'utf8');
    if (parsed.text?.trim() && fallbackBytes <= 15 * megabyte) {
      pdfFallback = { text: parsed.text, textFormat: 'text' };
    } else if (fallbackBytes > 15 * megabyte) {
      logger.warn('[processAgentFileUpload] PDF text fallback exceeds storage limit', {
        filename: sanitizeFilename(file.originalname),
        limitBytes: 15 * megabyte,
      });
    }
  } catch (error) {
    logger.warn('[processAgentFileUpload] PDF text fallback unavailable', {
      filename: sanitizeFilename(file.originalname),
      reason: error?.message,
    });
  }
}
```

Inside the existing `removeNullishValues` object used to create `fileInfo`, add `...pdfFallback` immediately after `source`:

```js
source,
...pdfFallback,
```

Do not create a second file row or expose extracted content in logs.

- [ ] **Step 4: Run the focused upload suite and confirm GREEN**

Run:

```powershell
cd api
npx jest server/services/Files/process.spec.js --runInBand
```

Expected: PASS, including existing context, retention, File Search, and Code Environment upload cases.

- [ ] **Step 5: Commit the hybrid PDF persistence**

```powershell
git add api/server/services/Files/process.js api/server/services/Files/process.spec.js
git commit -m "feat: prepare PDF text fallback on upload"
```

### Task 4: Add Request-Scoped Text Fallback Processing

**Files:**

- Modify: `packages/data-provider/src/config.ts`
- Modify: `packages/data-provider/src/types.ts`
- Modify: `packages/data-provider/src/createPayload.ts`
- Create: `packages/data-provider/src/createPayload.spec.ts`
- Modify: `packages/api/src/files/context.ts`
- Create: `packages/api/src/files/context.spec.ts`
- Modify: `api/app/clients/BaseClient.js`
- Modify: `api/app/clients/specs/BaseClient.test.js`

- [ ] **Step 1: Write a failing payload test**

```ts
import { EModelEndpoint } from './schemas';
import { FileInputMode } from './config';
import createPayload from './createPayload';
import type { TSubmission } from './types';

it('copies PDF fallback flags into the request payload', () => {
  const submission = {
    userMessage: { messageId: 'user-1', text: 'summarize', files: [{ file_id: 'pdf-1' }] },
    initialResponse: { messageId: 'assistant-1', text: '' },
    messages: [],
    isTemporary: false,
    conversation: { conversationId: 'conversation-1' },
    endpointOption: { endpoint: EModelEndpoint.agents },
    fileInputMode: FileInputMode.TEXT_FALLBACK,
    fileFallbackAttempted: true,
  } as TSubmission;

  expect(createPayload(submission).payload).toEqual(
    expect.objectContaining({
      fileInputMode: 'text_fallback',
      fileFallbackAttempted: true,
    }),
  );
});
```

- [ ] **Step 2: Write failing file-context tests**

```ts
import { FileInputMode, FileSources } from 'librechat-data-provider';
import type { IMongoFile } from '@librechat/data-schemas';
import type { ServerRequest } from '~/types';
import { extractFileContext } from './context';

const pdf = {
  file_id: 'pdf-1',
  filename: 'report.pdf',
  type: 'application/pdf',
  source: FileSources.local,
  text: 'Fallback PDF text',
} as IMongoFile;

const req = { body: { fileTokenLimit: 1000 }, config: {} } as ServerRequest;
const tokenCountFn = async (text: string) => text.length;

it('keeps original-source PDF text dormant on the first attempt', async () => {
  await expect(
    extractFileContext({ attachments: [pdf], req, tokenCountFn }),
  ).resolves.toBeUndefined();
});

it('formats original-source PDF text in text_fallback mode', async () => {
  await expect(
    extractFileContext({
      attachments: [pdf],
      req,
      tokenCountFn,
      fileInputMode: FileInputMode.TEXT_FALLBACK,
    }),
  ).resolves.toContain('# "report.pdf"\nFallback PDF text');
});
```

- [ ] **Step 3: Run payload and context tests and confirm RED**

Run:

```powershell
cd packages/data-provider
npx jest src/createPayload.spec.ts --runInBand
cd ../api
npx jest src/files/context.spec.ts --runInBand
```

Expected: FAIL because `FileInputMode` and the new request fields do not exist, and original-source PDF text is always ignored.

- [ ] **Step 4: Add shared request types and payload fields**

Define and export in `packages/data-provider/src/config.ts`:

```ts
export enum FileInputMode {
  TEXT_FALLBACK = 'text_fallback',
}
```

Import the enum as a type at the top of `packages/data-provider/src/types.ts`:

```ts
import type { FileInputMode } from './config';
```

Add to both `TPayload` and `TSubmission`:

```ts
fileInputMode?: FileInputMode;
fileFallbackAttempted?: boolean;
```

Add to `ErrorTypes` for later SSE recognition:

```ts
FILE_INPUT_UNSUPPORTED = 'FILE_INPUT_UNSUPPORTED',
```

Add these two names to the existing `submission` destructuring in `createPayload`:

```ts
fileInputMode,
fileFallbackAttempted,
```

Add these two properties after `manualSkills` in the payload object:

```ts
fileInputMode,
fileFallbackAttempted,
```

- [ ] **Step 5: Activate dormant PDF text only for fallback mode**

Add `fileInputMode?: FileInputMode` to `extractFileContext`. Replace the full `for (const file of attachments)` loop with:

````ts
for (const file of attachments) {
  const source = file.source ?? FileSources.local;
  const isTextFile = source === FileSources.text;
  const isFallbackPdf =
    fileInputMode === FileInputMode.TEXT_FALLBACK &&
    file.type === 'application/pdf' &&
    source !== FileSources.text;

  if (!file.text || (!isTextFile && !isFallbackPdf)) {
    continue;
  }

  const { text: limitedText, wasTruncated } = await processTextWithTokenLimit({
    text: file.text,
    tokenLimit: fileTokenLimit,
    tokenCountFn,
  });

  if (wasTruncated) {
    logger.debug(
      `[extractFileContext] Text content truncated for file: ${file.filename} due to token limits`,
    );
  }

  resultText += `${!resultText ? 'Attached document(s):\n```md' : '\n\n---\n\n'}# "${file.filename}"\n${limitedText}\n`;
}
````

- [ ] **Step 6: Make BaseClient switch representations without dropping other media**

Add `FileInputMode` to the existing `librechat-data-provider` destructuring import, then add this method to `BaseClient`:

```js
  isFileTextFallback() {
    return (
      this.options.req?.body?.fileInputMode === FileInputMode.TEXT_FALLBACK &&
      this.options.req?.body?.fileFallbackAttempted === true
    );
  }
```

Pass the mode to `extractFileContext`:

```js
const fileContext = await extractFileContext({
  attachments,
  req: this.options?.req,
  tokenCountFn: (text) => countTokens(text),
  fileInputMode: this.isFileTextFallback() ? FileInputMode.TEXT_FALLBACK : undefined,
});
```

In the single categorization loop, before adding a PDF document block:

```js
const usePdfTextFallback =
  this.isFileTextFallback() &&
  file.type === 'application/pdf' &&
  file.source !== FileSources.text &&
  !!file.text?.trim();

if (usePdfTextFallback) {
  allFiles.push(file);
  continue;
}
```

Images, audio, video, and non-fallback files continue through their existing branches. Do not add both PDF text and a native document block.

- [ ] **Step 7: Add BaseClient regression tests**

Use a PDF with `source: local, text: 'Fallback PDF text'` and an image in the same attachment list. Assert:

```js
it('uses native PDF on the first attempt', async () => {
  TestClient.options.req.body = {};
  TestClient.addDocuments = jest.fn().mockResolvedValue([pdf]);
  TestClient.addImageURLs = jest.fn().mockResolvedValue([image]);

  await TestClient.processAttachments(message, [pdf, image]);

  expect(TestClient.addDocuments).toHaveBeenCalledWith(message, [pdf]);
  expect(TestClient.addImageURLs).toHaveBeenCalledWith(message, [image]);
});

it('uses token-limited PDF text and preserves the image in fallback mode', async () => {
  TestClient.options.req.body = {
    fileInputMode: 'text_fallback',
    fileFallbackAttempted: true,
    fileTokenLimit: 1000,
  };
  TestClient.addDocuments = jest.fn();
  TestClient.addImageURLs = jest.fn().mockResolvedValue([image]);

  await TestClient.addFileContextToMessage(message, [pdf, image]);
  await TestClient.processAttachments(message, [pdf, image]);

  expect(message.fileContext).toContain('Fallback PDF text');
  expect(TestClient.addDocuments).not.toHaveBeenCalled();
  expect(TestClient.addImageURLs).toHaveBeenCalledWith(message, [image]);
});
```

- [ ] **Step 8: Build dependencies and run focused tests**

Run:

```powershell
npm run build:data-provider
cd packages/data-provider
npx jest src/createPayload.spec.ts --runInBand
cd ../api
npx jest src/files/context.spec.ts --runInBand
cd ../../api
npx jest app/clients/specs/BaseClient.test.js --runInBand
```

Expected: all tests PASS. The first attempt has native PDF only; fallback has extracted text only and retains images.

- [ ] **Step 9: Commit request and attachment switching**

```powershell
git add packages/data-provider/src/config.ts packages/data-provider/src/types.ts packages/data-provider/src/createPayload.ts packages/data-provider/src/createPayload.spec.ts packages/api/src/files/context.ts packages/api/src/files/context.spec.ts api/app/clients/BaseClient.js api/app/clients/specs/BaseClient.test.js
git commit -m "feat: switch PDFs to request text fallback"
```

### Task 5: Normalize Only Explicit File-Input Rejections

**Files:**

- Create: `packages/api/src/files/fallback.ts`
- Create: `packages/api/src/files/fallback.spec.ts`
- Modify: `packages/api/src/files/index.ts`

- [ ] **Step 1: Write the strict classifier matrix**

```ts
import { FileInputMode, FileSources } from 'librechat-data-provider';
import type { IMongoFile } from '@librechat/data-schemas';
import { normalizeFileInputUnsupportedError } from './fallback';

const hybridPdf = {
  file_id: 'pdf-1',
  filename: 'report.pdf',
  type: 'application/pdf',
  source: FileSources.local,
  text: 'Fallback text',
} as IMongoFile;

const classify = (error: unknown, overrides = {}) =>
  normalizeFileInputUnsupportedError({
    error,
    attachments: [hybridPdf],
    assistantOutputSeen: false,
    ...overrides,
  });

describe('normalizeFileInputUnsupportedError', () => {
  test.each([400, 415, 422])('accepts explicit input_file rejection with status %s', (status) => {
    const result = classify({
      response: {
        status,
        data: { error: { code: 'unsupported_file', message: 'input_file is not supported' } },
      },
    });
    expect(JSON.parse(result?.message ?? '{}')).toEqual({
      code: 'FILE_INPUT_UNSUPPORTED',
      status,
      filenames: ['report.pdf'],
    });
  });

  it('accepts a strict message fallback when structured code is absent', () => {
    expect(
      classify({ status: 400, message: 'Unknown parameter: input_file.file_data' }),
    ).not.toBeNull();
  });

  test.each([
    [{ status: 401, message: 'input_file is not supported' }, 'authentication'],
    [{ status: 429, message: 'input_file is not supported' }, 'rate limit'],
    [{ status: 500, message: 'input_file is not supported' }, 'provider 5xx'],
    [
      { status: 400, code: 'invalid_request_error', message: 'invalid request' },
      'generic invalid request',
    ],
    [{ code: 'ECONNRESET', message: 'network failure' }, 'network failure'],
  ])('rejects %s errors', (error) => {
    expect(classify(error)).toBeNull();
  });

  it('rejects when assistant output already exists', () => {
    expect(
      classify(
        { status: 400, message: 'input_file is not supported' },
        { assistantOutputSeen: true },
      ),
    ).toBeNull();
  });

  it('rejects a PDF with no usable fallback text', () => {
    expect(
      classify(
        { status: 400, message: 'input_file is not supported' },
        { attachments: [{ ...hybridPdf, text: '   ' }] },
      ),
    ).toBeNull();
  });

  it('rejects an already-fallback request', () => {
    expect(
      classify(
        { status: 400, message: 'input_file is not supported' },
        { fileInputMode: FileInputMode.TEXT_FALLBACK },
      ),
    ).toBeNull();
  });
});
```

- [ ] **Step 2: Run the classifier test and confirm RED**

Run:

```powershell
cd packages/api
npx jest src/files/fallback.spec.ts --runInBand
```

Expected: FAIL because the module does not exist.

- [ ] **Step 3: Implement status, structured-code, and message gates**

```ts
import { ErrorTypes, FileInputMode, FileSources } from 'librechat-data-provider';
import type { IMongoFile } from '@librechat/data-schemas';

type ErrorLike = {
  status?: number | string;
  statusCode?: number | string;
  code?: string;
  message?: string;
  error?: ErrorLike | string;
  cause?: ErrorLike;
  response?: { status?: number | string; data?: ErrorLike | string };
};

type NormalizeParams = {
  error: unknown;
  attachments?: IMongoFile[];
  assistantOutputSeen: boolean;
  fileInputMode?: FileInputMode;
};

const ELIGIBLE_STATUS = new Set([400, 415, 422]);
const ELIGIBLE_CODES = new Set([
  'unsupported_file',
  'unsupported_file_type',
  'invalid_file',
  'invalid_file_type',
  'invalid_input_file',
  'file_input_unsupported',
]);
const FILE_REFERENCE =
  /(?:input_file|file_data|(?:file|document|pdf)[ _-]?(?:input|upload|content))/i;
const REJECTION = /(?:unsupported|not supported|invalid|unknown|not allowed|unrecognized)/i;

const asErrorLike = (value: unknown): ErrorLike | undefined =>
  value != null && typeof value === 'object' ? (value as ErrorLike) : undefined;

const getStatus = (error: ErrorLike): number | undefined => {
  const value = error.response?.status ?? error.status ?? error.statusCode;
  const status = Number(value);
  return Number.isInteger(status) ? status : undefined;
};

const collectErrorText = (error: ErrorLike): { codes: string[]; messages: string[] } => {
  const responseData = asErrorLike(error.response?.data);
  const nested = [
    error,
    asErrorLike(error.error),
    responseData,
    asErrorLike(responseData?.error),
    error.cause,
  ].filter((value): value is ErrorLike => value != null);
  const codes: string[] = [];
  const messages: string[] = [];
  for (const value of nested) {
    if (typeof value.code === 'string') codes.push(value.code.toLowerCase());
    if (typeof value.message === 'string') messages.push(value.message);
    if (typeof value.error === 'string') messages.push(value.error);
    if (typeof value.response?.data === 'string') messages.push(value.response.data);
  }
  return { codes, messages };
};

export class FileInputUnsupportedError extends Error {
  readonly code = ErrorTypes.FILE_INPUT_UNSUPPORTED;
  readonly status: number;
  readonly filenames: string[];

  constructor(status: number, filenames: string[]) {
    super(JSON.stringify({ code: ErrorTypes.FILE_INPUT_UNSUPPORTED, status, filenames }));
    this.name = 'FileInputUnsupportedError';
    this.status = status;
    this.filenames = filenames;
  }
}

export const normalizeFileInputUnsupportedError = ({
  error,
  attachments = [],
  assistantOutputSeen,
  fileInputMode,
}: NormalizeParams): FileInputUnsupportedError | null => {
  if (assistantOutputSeen || fileInputMode === FileInputMode.TEXT_FALLBACK) return null;

  const eligiblePdfs = attachments.filter(
    (file) =>
      file.type === 'application/pdf' && file.source !== FileSources.text && !!file.text?.trim(),
  );
  if (eligiblePdfs.length === 0) return null;

  const candidate = asErrorLike(error);
  if (!candidate) return null;
  const status = getStatus(candidate);
  if (status == null || !ELIGIBLE_STATUS.has(status)) return null;

  const { codes, messages } = collectErrorText(candidate);
  const structuredMatch = codes.some((code) => ELIGIBLE_CODES.has(code));
  const messageMatch = messages.some(
    (message) => FILE_REFERENCE.test(message) && REJECTION.test(message),
  );
  if (!structuredMatch && !messageMatch) return null;

  return new FileInputUnsupportedError(
    status,
    eligiblePdfs.map((file) => file.filename),
  );
};
```

Export it from `packages/api/src/files/index.ts`:

```ts
export * from './fallback';
```

- [ ] **Step 4: Run tests, build the package, and confirm GREEN**

Run:

```powershell
cd packages/api
npx jest src/files/fallback.spec.ts --runInBand
npm run build
```

Expected: test PASS and package build succeeds without TypeScript diagnostics.

- [ ] **Step 5: Commit the classifier**

```powershell
git add packages/api/src/files/fallback.ts packages/api/src/files/fallback.spec.ts packages/api/src/files/index.ts
git commit -m "feat: classify unsupported provider file input"
```

### Task 6: Propagate the Normalized Agent Error Before Generic Content

**Files:**

- Modify: `api/server/controllers/agents/client.js`
- Modify: `api/server/controllers/agents/client.test.js`

- [ ] **Step 1: Write failing AgentClient guard tests**

```js
describe('getFileInputFallbackError', () => {
  const upstream = {
    response: {
      status: 400,
      data: { error: { code: 'unsupported_file', message: 'input_file is unsupported' } },
    },
  };
  const pdf = {
    file_id: 'pdf-1',
    filename: 'report.pdf',
    type: 'application/pdf',
    source: 'local',
    text: 'CONFIDENTIAL_PDF_TEXT',
  };

  it('normalizes an eligible first-attempt failure before output', () => {
    client.options.attachments = [pdf];
    client.options.req.body.fileInputMode = undefined;
    client.contentParts = [];

    expect(client.getFileInputFallbackError(upstream)?.code).toBe('FILE_INPUT_UNSUPPORTED');
  });

  it('does not normalize after any content part exists', () => {
    client.options.attachments = [pdf];
    client.contentParts = [{ type: 'text', text: 'partial answer' }];

    expect(client.getFileInputFallbackError(upstream)).toBeNull();
  });

  it('rethrows the normalized error before generic error content is appended', () => {
    const { logger } = require('@librechat/data-schemas');
    client.options.attachments = [pdf];
    client.options.req.body.fileInputMode = undefined;
    client.options.req.body.key = 'secret-key-that-must-not-be-logged';
    client.contentParts = [];

    expect(() => client.rethrowFileInputFallback(upstream)).toThrow(/FILE_INPUT_UNSUPPORTED/);
    expect(client.contentParts).toEqual([]);
    expect(logger.warn).toHaveBeenCalledWith(
      '[AgentClient] Native file input rejected; text fallback available',
      expect.objectContaining({
        status: 400,
        code: 'FILE_INPUT_UNSUPPORTED',
        fallback: true,
      }),
    );
    const logPayload = JSON.stringify(logger.warn.mock.calls.at(-1));
    expect(logPayload).not.toContain('secret-key-that-must-not-be-logged');
    expect(logPayload).not.toContain('CONFIDENTIAL_PDF_TEXT');
  });
});
```

- [ ] **Step 2: Run the AgentClient test and confirm RED**

Run:

```powershell
cd api
npx jest server/controllers/agents/client.test.js --runInBand
```

Expected: FAIL because `getFileInputFallbackError` is not defined.

- [ ] **Step 3: Add a narrow AgentClient adapter and rethrow in the catch path**

Import `normalizeFileInputUnsupportedError` from `@librechat/api` and add:

```js
  getFileInputFallbackError(error) {
    return normalizeFileInputUnsupportedError({
      error,
      attachments: Array.isArray(this.options.attachments) ? this.options.attachments : [],
      assistantOutputSeen: this.contentParts.length > 0,
      fileInputMode: this.options.req?.body?.fileInputMode,
    });
  }
```

Add this adjacent method, which owns the sanitized decision log and propagation:

```js
  rethrowFileInputFallback(error) {
    const fallbackError = this.getFileInputFallbackError(error);
    if (!fallbackError) return;

    logger.warn('[AgentClient] Native file input rejected; text fallback available', {
      endpoint: this.options.agent?.endpoint ?? this.options.endpoint,
      model: this.options.agent?.model ?? this.options.req?.body?.model,
      status: fallbackError.status,
      code: fallbackError.code,
      fallback: true,
    });
    throw fallbackError;
  }
```

Call it at the start of the non-abort branch in `chatCompletion`'s catch:

```js
this.rethrowFileInputFallback(err);
```

Only unmatched errors continue to the existing generic `ContentTypes.ERROR` behavior. The thrown error's message is structured JSON, so both the resumable `GenerationJobManager.emitError` path and legacy error response preserve the internal code without logging file bytes, extracted text, or keys.

- [ ] **Step 4: Run Agent and classifier suites**

Run:

```powershell
npm run build:api
cd api
npx jest server/controllers/agents/client.test.js --runInBand
cd ../packages/api
npx jest src/files/fallback.spec.ts --runInBand
```

Expected: PASS. Verify the logger assertion contains endpoint/model/status/code/fallback only.

- [ ] **Step 5: Commit Agent error propagation**

```powershell
git add api/server/controllers/agents/client.js api/server/controllers/agents/client.test.js
git commit -m "feat: surface eligible file input failures"
```

### Task 7: Build the Shared One-Shot Client Coordinator

**Files:**

- Create: `client/src/hooks/SSE/fileFallback.ts`
- Create: `client/src/hooks/SSE/__tests__/fileFallback.spec.ts`

- [ ] **Step 1: Write failing coordinator tests**

```ts
import type { EventSubmission, TSubmission } from 'librechat-data-provider';
import { startFileFallback } from '../fileFallback';

const submission = {
  messages: [{ messageId: 'prior', text: 'prior' }],
  userMessage: { messageId: 'user-1', text: 'summarize' },
  initialResponse: {
    messageId: 'assistant-1',
    parentMessageId: 'user-1',
    text: '',
    content: [],
    error: false,
  },
  conversation: { conversationId: 'conversation-1' },
  endpointOption: { endpoint: 'agents' },
  isTemporary: false,
} as EventSubmission;

const fallbackData = {
  text: JSON.stringify({
    code: 'FILE_INPUT_UNSUPPORTED',
    status: 400,
    filenames: ['report.pdf'],
  }),
};

const setup = () => ({
  setSubmission: jest.fn<void, [TSubmission]>(),
  setMessages: jest.fn(),
  showToast: jest.fn(),
  localize: jest.fn((key: string) =>
    key === 'com_ui_upload_provider' ? 'Upload to Provider' : 'Upload as Text',
  ),
});

it('reuses the turn, warns once, and marks the single retry', () => {
  const deps = setup();
  expect(
    startFileFallback({
      data: fallbackData,
      submission,
      assistantOutputSeen: false,
      aborted: false,
      ...deps,
    }),
  ).toBe(true);

  expect(deps.setMessages).toHaveBeenCalledWith([
    submission.messages[0],
    submission.userMessage,
    expect.objectContaining({ messageId: 'assistant-1', text: '', error: false }),
  ]);
  expect(deps.setSubmission).toHaveBeenCalledWith(
    expect.objectContaining({
      fileInputMode: 'text_fallback',
      fileFallbackAttempted: true,
    }),
  );
  expect(deps.showToast).toHaveBeenCalledTimes(1);
  expect(deps.showToast.mock.calls[0][0].message).toBe(
    'report.pdf: Upload to Provider -> Upload as Text',
  );
});

it('does not duplicate the user message when retrying a regeneration', () => {
  const deps = setup();
  const regenerate = {
    ...submission,
    isRegenerate: true,
    messages: [submission.messages[0], submission.userMessage],
  };

  expect(
    startFileFallback({
      data: fallbackData,
      submission: regenerate,
      assistantOutputSeen: false,
      aborted: false,
      ...deps,
    }),
  ).toBe(true);
  expect(deps.setMessages).toHaveBeenCalledWith([
    submission.messages[0],
    submission.userMessage,
    expect.objectContaining({ messageId: 'assistant-1' }),
  ]);
});

test.each([
  [{ fileFallbackAttempted: true }, false, false],
  [{}, true, false],
  [{}, false, true],
])(
  'does not retry loops, streamed output, or aborts',
  (overrides, assistantOutputSeen, aborted) => {
    const deps = setup();
    const started = startFileFallback({
      data: fallbackData,
      submission: { ...submission, ...overrides },
      assistantOutputSeen,
      aborted,
      ...deps,
    });
    expect(started).toBe(false);
    expect(deps.setSubmission).not.toHaveBeenCalled();
    expect(deps.showToast).not.toHaveBeenCalled();
  },
);

it('ignores auth, rate-limit, network, and 5xx data without the internal code', () => {
  const deps = setup();
  for (const data of [
    { text: '401 unauthorized' },
    { text: '429 rate limited' },
    { text: 'network error' },
    { text: '500 provider failed' },
  ]) {
    expect(
      startFileFallback({
        data,
        submission,
        assistantOutputSeen: false,
        aborted: false,
        ...deps,
      }),
    ).toBe(false);
  }
});
```

- [ ] **Step 2: Run the coordinator test and confirm RED**

Run:

```powershell
cd client
npx jest src/hooks/SSE/__tests__/fileFallback.spec.ts --runInBand
```

Expected: FAIL because `startFileFallback` does not exist.

- [ ] **Step 3: Implement nested error parsing and the side-effect boundary**

```ts
import { ErrorTypes, FileInputMode } from 'librechat-data-provider';
import type { EventSubmission, TSubmission } from 'librechat-data-provider';
import type { TResData } from '~/common';
import type { TranslationKeys } from '~/hooks/useLocalize';

type FallbackPayload = {
  code: ErrorTypes.FILE_INPUT_UNSUPPORTED;
  filenames: string[];
  status: number;
};

type CoordinatorParams = {
  data?: TResData | { text?: string; error?: string; message?: string };
  submission: EventSubmission;
  assistantOutputSeen: boolean;
  aborted: boolean;
  setSubmission: (submission: TSubmission) => void;
  setMessages: (messages: EventSubmission['messages']) => void;
  showToast: (toast: { message: string; status: 'warning'; duration: number }) => void;
  localize: (key: TranslationKeys) => string;
};

const parseJson = (value: string): unknown => {
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
};

const parseFallbackPayload = (data: CoordinatorParams['data']): FallbackPayload | null => {
  let value: unknown = data;
  for (let depth = 0; depth < 3; depth++) {
    if (typeof value === 'string') {
      value = parseJson(value);
      continue;
    }
    if (value == null || typeof value !== 'object') return null;
    const candidate = value as {
      code?: string;
      status?: number;
      filenames?: string[];
      text?: unknown;
      error?: unknown;
      message?: unknown;
    };
    if (
      candidate.code === ErrorTypes.FILE_INPUT_UNSUPPORTED &&
      typeof candidate.status === 'number' &&
      Array.isArray(candidate.filenames) &&
      candidate.filenames.every((name) => typeof name === 'string')
    ) {
      return candidate as FallbackPayload;
    }
    value = candidate.text ?? candidate.error ?? candidate.message;
  }
  return null;
};

export const startFileFallback = ({
  data,
  submission,
  assistantOutputSeen,
  aborted,
  setSubmission,
  setMessages,
  showToast,
  localize,
}: CoordinatorParams): boolean => {
  if (assistantOutputSeen || aborted || submission.fileFallbackAttempted === true) return false;
  const fallback = parseFallbackPayload(data);
  if (!fallback) return false;

  const initialResponse = {
    ...submission.initialResponse,
    text: '',
    content: [],
    error: false,
    unfinished: false,
  };
  const retry: TSubmission = {
    ...submission,
    initialResponse,
    fileInputMode: FileInputMode.TEXT_FALLBACK,
    fileFallbackAttempted: true,
  };

  const retryMessages = submission.isRegenerate
    ? [...submission.messages, initialResponse]
    : [...submission.messages, submission.userMessage, initialResponse];
  setMessages(retryMessages);
  showToast({
    message: `${fallback.filenames.join(', ')}: ${localize('com_ui_upload_provider')} -> ${localize('com_ui_upload_ocr_text')}`,
    status: 'warning',
    duration: 5000,
  });
  setSubmission(retry);
  return true;
};
```

No new translation key or generated locale change is needed.

- [ ] **Step 4: Run the coordinator test and typecheck**

Run:

```powershell
cd client
npx jest src/hooks/SSE/__tests__/fileFallback.spec.ts --runInBand
npm run typecheck
```

Expected: PASS with exactly one toast, one submission replacement, and no duplicate messages.

- [ ] **Step 5: Commit the coordinator**

```powershell
git add client/src/hooks/SSE/fileFallback.ts client/src/hooks/SSE/__tests__/fileFallback.spec.ts
git commit -m "feat: coordinate one PDF text retry"
```

### Task 8: Integrate the Coordinator with Ordinary SSE

**Files:**

- Modify: `client/src/hooks/SSE/useSSE.ts`
- Create: `client/src/hooks/SSE/__tests__/useSSE.spec.tsx`

- [ ] **Step 1: Write failing ordinary-SSE integration tests**

Create a captured SSE and run-indexed setter harness:

```tsx
import { act, renderHook, waitFor } from '@testing-library/react';
import type { TMessage, TSubmission } from 'librechat-data-provider';
import useSSE from '../useSSE';

type Listener = (event: MessageEvent & { responseCode?: number }) => void;
const listeners: Record<string, Listener> = {};
const mockClose = jest.fn();
const mockSetSubmission = jest.fn();
const mockErrorHandler = jest.fn();
const mockSetMessages = jest.fn();

jest.mock('sse.js', () => ({
  SSE: jest.fn(() => ({
    readyState: 2,
    headers: {},
    addEventListener: (name: string, listener: Listener) => {
      listeners[name] = listener;
    },
    stream: jest.fn(),
    close: mockClose,
    dispatchEvent: jest.fn(),
  })),
}));

jest.mock('recoil', () => ({
  useSetRecoilState: jest.fn((atom: { key: string }) =>
    atom.key === 'submission' ? mockSetSubmission : jest.fn(),
  ),
}));

jest.mock('~/store', () => ({
  __esModule: true,
  default: {
    activeRunFamily: () => ({ key: 'activeRun' }),
    abortScrollFamily: () => ({ key: 'abortScroll' }),
    showStopButtonByIndex: () => ({ key: 'showStop' }),
    submissionByIndex: () => ({ key: 'submission' }),
  },
}));

jest.mock('@librechat/client', () => ({
  useToastContext: () => ({ showToast: jest.fn() }),
}));

jest.mock('~/hooks/useLocalize', () => ({
  __esModule: true,
  default: () => (key: string) => key,
}));

jest.mock('~/hooks/AuthContext', () => ({
  useAuthContext: () => ({ token: 'token', isAuthenticated: true }),
}));

jest.mock('~/data-provider', () => ({
  useGetStartupConfig: () => ({ data: { balance: { enabled: false } } }),
  useGetUserBalance: () => ({ refetch: jest.fn() }),
}));

jest.mock('../useEventHandlers', () => ({
  __esModule: true,
  default: () => ({
    clearStepMaps: jest.fn(),
    stepHandler: jest.fn(),
    syncHandler: jest.fn(),
    finalHandler: jest.fn(),
    errorHandler: mockErrorHandler,
    messageHandler: jest.fn(),
    contentHandler: jest.fn(),
    createdHandler: jest.fn(),
    titleHandler: jest.fn(),
    attachmentHandler: jest.fn(),
    abortConversation: jest.fn(),
  }),
}));

jest.mock('../useUsageHandler', () => ({
  __esModule: true,
  default: () => ({
    contextHandler: jest.fn(),
    usageHandler: jest.fn(),
    tapStream: jest.fn(),
    tapContent: jest.fn(),
    finalizeUsage: jest.fn(),
    resetLive: jest.fn(),
    attributePending: jest.fn(),
  }),
}));

jest.mock('librechat-data-provider', () => {
  const actual = jest.requireActual('librechat-data-provider');
  return {
    ...actual,
    createPayload: () => ({ server: '/api/agents/chat', payload: {} }),
    removeNullishValues: (value: object) => value,
  };
});

const buildSubmission = (): TSubmission => ({
  messages: [],
  userMessage: {
    messageId: 'user-1',
    conversationId: 'conversation-1',
    text: 'summarize',
    isCreatedByUser: true,
  } as TMessage,
  initialResponse: {
    messageId: 'assistant-1',
    conversationId: 'conversation-1',
    text: '',
    content: [],
    isCreatedByUser: false,
  } as TMessage,
  conversation: { conversationId: 'conversation-1' },
  endpointOption: { endpoint: 'agents' },
  isTemporary: false,
});

const chatHelpers = {
  setMessages: mockSetMessages,
  getMessages: jest.fn(() => [] as TMessage[]),
  setConversation: jest.fn(),
  setIsSubmitting: jest.fn(),
  newConversation: jest.fn(),
};

const emit = (name: string, data: object) =>
  act(async () => listeners[name]({ data: JSON.stringify(data) } as MessageEvent));

it('replaces the ordinary SSE submission on a pre-output file rejection', async () => {
  const { unmount } = renderHook(() => useSSE(buildSubmission(), chatHelpers));
  await emit('error', {
    error: JSON.stringify({
      code: 'FILE_INPUT_UNSUPPORTED',
      status: 400,
      filenames: ['report.pdf'],
    }),
  });

  await waitFor(() =>
    expect(mockSetSubmission).toHaveBeenCalledWith(
      expect.objectContaining({
        fileInputMode: 'text_fallback',
        fileFallbackAttempted: true,
      }),
    ),
  );
  expect(mockClose).toHaveBeenCalled();
  expect(mockErrorHandler).not.toHaveBeenCalled();
  unmount();
});

it('renders the original error after any ordinary SSE content event', async () => {
  const { unmount } = renderHook(() => useSSE(buildSubmission(), chatHelpers));
  await emit('message', { type: 'text', text: 'partial' });
  await emit('error', {
    error: JSON.stringify({
      code: 'FILE_INPUT_UNSUPPORTED',
      status: 400,
      filenames: ['report.pdf'],
    }),
  });

  await waitFor(() => expect(mockErrorHandler).toHaveBeenCalledTimes(1));
  expect(mockSetSubmission).not.toHaveBeenCalled();
  unmount();
});
```

- [ ] **Step 2: Run the ordinary SSE test and confirm RED**

Run:

```powershell
cd client
npx jest src/hooks/SSE/__tests__/useSSE.spec.tsx --runInBand
```

Expected: FAIL because ordinary SSE always calls `errorHandler` and does not replace the submission.

- [ ] **Step 3: Track output conservatively and call the shared coordinator**

Add the run-indexed setter and toast/localization dependencies:

```ts
const setSubmission = useSetRecoilState(store.submissionByIndex(runIndex));
const { showToast } = useToastContext();
const localize = useLocalize();
```

Inside the effect initialize:

```ts
let assistantOutputSeen = false;
```

Set it to `true` before handling any attachment, approval, step, content, reasoning, tool, or non-empty legacy assistant message event. Do not set it for `created`, title, usage, sync metadata, open, cancel, or empty keepalive events.

At the start of the error listener after parsing `data`:

```ts
const fallbackStarted = startFileFallback({
  data,
  submission: { ...submission, userMessage } as EventSubmission,
  assistantOutputSeen,
  aborted: false,
  setSubmission,
  setMessages,
  showToast,
  localize,
});
if (fallbackStarted) {
  sse.close();
  return;
}
```

Call the existing `errorHandler` only when this returns `false`. The original error is suppressed only after the retry atom has been set.

- [ ] **Step 4: Run ordinary SSE, coordinator, and event-handler tests**

Run:

```powershell
cd client
npx jest src/hooks/SSE/__tests__/useSSE.spec.tsx src/hooks/SSE/__tests__/fileFallback.spec.ts src/hooks/SSE/__tests__/useEventHandlers.spec.ts --runInBand
npm run typecheck
```

Expected: PASS. The no-output error starts one retry; output, abort, and the second rejection render normally.

- [ ] **Step 5: Commit ordinary SSE integration**

```powershell
git add client/src/hooks/SSE/useSSE.ts client/src/hooks/SSE/__tests__/useSSE.spec.tsx
git commit -m "feat: retry unsupported PDFs in ordinary SSE"
```

### Task 9: Integrate the Coordinator with Resumable SSE

**Files:**

- Modify: `client/src/hooks/SSE/useResumableSSE.ts`
- Modify: `client/src/hooks/SSE/__tests__/useResumableSSE.spec.ts`

- [ ] **Step 1: Write failing resumable start and stream-error tests**

Add toast/localization mocks to the existing harness:

```ts
const mockShowToast = jest.fn();

jest.mock('@librechat/client', () => ({
  useToastContext: () => ({ showToast: mockShowToast }),
}));

jest.mock('~/hooks/useLocalize', () => ({
  __esModule: true,
  default: () => (key: string) => key,
}));
```

Reset `mockShowToast` in the existing `beforeEach`, then add these three focused cases using the file's `buildSubmission`, `buildChatHelpers`, `getLastSSE`, `request.post`, and captured mocks:

```ts
it('retries a start-generation FILE_INPUT_UNSUPPORTED response once', async () => {
  (request.post as jest.Mock).mockRejectedValueOnce({
    response: {
      status: 400,
      data: {
        code: 'FILE_INPUT_UNSUPPORTED',
        status: 400,
        filenames: ['report.pdf'],
      },
    },
  });

  const submission = buildSubmission();
  const chatHelpers = buildChatHelpers();
  const { unmount } = renderHook(() => useResumableSSE(submission, chatHelpers));

  await waitFor(() =>
    expect(mockSetSubmission).toHaveBeenCalledWith(
      expect.objectContaining({
        fileInputMode: 'text_fallback',
        fileFallbackAttempted: true,
      }),
    ),
  );
  expect(mockErrorHandler).not.toHaveBeenCalled();
  expect(mockShowToast).toHaveBeenCalledTimes(1);
  unmount();
});

it('retries a server-sent file rejection without marking the old run as an error', async () => {
  const submission = buildSubmission();
  const chatHelpers = buildChatHelpers();
  const { unmount } = renderHook(() => useResumableSSE(submission, chatHelpers));
  await waitFor(() => expect(mockSSEInstances).toHaveLength(1));
  const sse = getLastSSE();

  await act(async () => {
    sse._emit('error', {
      data: JSON.stringify({
        error: JSON.stringify({
          code: 'FILE_INPUT_UNSUPPORTED',
          status: 415,
          filenames: ['report.pdf'],
        }),
      }),
    });
  });

  await waitFor(() => expect(mockSetSubmission).toHaveBeenCalledTimes(1));
  expect(mockErrorHandler).not.toHaveBeenCalled();
  expect(mockSetRunEnd).not.toHaveBeenCalledWith(expect.objectContaining({ outcome: 'error' }));
  expect(sse.close).toHaveBeenCalled();
  expect(mockShowToast).toHaveBeenCalledTimes(1);
  unmount();
});

it('does not retry a resumable rejection after a content event', async () => {
  const submission = buildSubmission();
  const chatHelpers = buildChatHelpers();
  const { unmount } = renderHook(() => useResumableSSE(submission, chatHelpers));
  await waitFor(() => expect(mockSSEInstances).toHaveLength(1));
  const sse = getLastSSE();

  await act(async () => {
    sse._emit('message', {
      data: JSON.stringify({ type: 'text', text: 'partial answer' }),
    });
    sse._emit('error', {
      data: JSON.stringify({
        error: JSON.stringify({
          code: 'FILE_INPUT_UNSUPPORTED',
          status: 400,
          filenames: ['report.pdf'],
        }),
      }),
    });
  });

  await waitFor(() => expect(mockErrorHandler).toHaveBeenCalledTimes(1));
  expect(mockSetSubmission).not.toHaveBeenCalledWith(
    expect.objectContaining({ fileFallbackAttempted: true }),
  );
  expect(mockShowToast).not.toHaveBeenCalled();
  unmount();
});
```

- [ ] **Step 2: Run the resumable SSE test and confirm RED**

Run:

```powershell
cd client
npx jest src/hooks/SSE/__tests__/useResumableSSE.spec.ts --runInBand
```

Expected: FAIL because start errors and server-sent errors always enter the existing terminal error path.

- [ ] **Step 3: Add one output flag for the active resumable attempt**

Load the coordinator UI dependencies in the hook:

```ts
const { showToast } = useToastContext();
const localize = useLocalize();
```

Add:

```ts
const assistantOutputSeenRef = useRef(false);
```

Reset it when a new submission attempt begins. Set it before handling attachment, approval, step, content, reasoning, tool, or non-empty legacy message events. Reconnection for the same stream must preserve the flag; a fallback submission resets it because it is a new attempt.

- [ ] **Step 4: Coordinate HTTP start failures**

In `startGeneration`, before the existing `errorHandler` call:

```ts
const fallbackStarted = startFileFallback({
  data: getStreamStartFailureData(errorData),
  submission: currentSubmission as EventSubmission,
  assistantOutputSeen: assistantOutputSeenRef.current,
  aborted: signal?.aborted === true,
  setSubmission,
  setMessages,
  showToast,
  localize,
});
if (fallbackStarted) {
  setStreamId(null);
  return null;
}
```

Do not execute the old `setSubmission(null)` branch when fallback starts.

- [ ] **Step 5: Coordinate server-sent errors before terminal UI state**

After closing the failed SSE and removing its active job, but before calling `errorHandler`, `setRunEnd`, or setting submission state to null:

```ts
const fallbackStarted = startFileFallback({
  data: { text: errorString },
  submission: currentSubmission as EventSubmission,
  assistantOutputSeen: assistantOutputSeenRef.current,
  aborted: false,
  setSubmission,
  setMessages,
  showToast,
  localize,
});
if (fallbackStarted) {
  clearStepMaps();
  setStreamId(null);
  reconnectAttemptRef.current = 0;
  return;
}
```

The old run is cleaned up, but no `outcome: 'error'`, duplicate error message, queued-message auto-send, or reconnect loop is produced when fallback starts. A second rejection follows the normal terminal error path because `fileFallbackAttempted` is already true.

- [ ] **Step 6: Run the full SSE test group and typecheck**

Run:

```powershell
cd client
npx jest src/hooks/SSE/__tests__/fileFallback.spec.ts src/hooks/SSE/__tests__/useSSE.spec.tsx src/hooks/SSE/__tests__/useResumableSSE.spec.ts src/hooks/SSE/__tests__/useEventHandlers.spec.ts --runInBand
npm run typecheck
```

Expected: PASS. Verify no test uses timers to create an unbounded retry, and all open SSE handles are closed by cleanup.

- [ ] **Step 7: Commit resumable SSE integration**

```powershell
git add client/src/hooks/SSE/useResumableSSE.ts client/src/hooks/SSE/__tests__/useResumableSSE.spec.ts
git commit -m "feat: retry unsupported PDFs in resumable SSE"
```

### Task 10: Run Regression, Build the Immutable Overlay, Deploy, and Verify Rollback

**Files:**

- Modify: `deploy/librechat-custom/Containerfile`
- Modify: `deploy/librechat-custom/compose.cloud.yml`

- [ ] **Step 1: Update the overlay manifest before building**

Add the two changed legacy backend files:

```dockerfile
COPY --chown=node:node process.js /app/api/server/services/Files/process.js
COPY --chown=node:node BaseClient.js /app/api/app/clients/BaseClient.js
```

Keep the existing `client.js`, `keys.js`, compiled client/data-provider/packages-api directories, checkpoint package, and Responses annotations patch. Change only the compose image tag:

```yaml
services:
  api:
    image: librechat-custom:v0.8.7-4
```

- [ ] **Step 2: Commit the immutable overlay manifest**

```powershell
git add deploy/librechat-custom/Containerfile deploy/librechat-custom/compose.cloud.yml
git commit -m "build: prepare automatic attachment routing image"
```

- [ ] **Step 3: Run focused backend and frontend suites**

Run:

```powershell
npm run build:data-provider
npm run build:api
cd packages/data-provider
npx jest src/createPayload.spec.ts src/file-config.spec.ts --runInBand
cd ../api
npx jest src/files/context.spec.ts src/files/fallback.spec.ts src/files/encode/document.spec.ts --runInBand
cd ../../api
npx jest server/services/Files/process.spec.js app/clients/specs/BaseClient.test.js server/controllers/agents/client.test.js --runInBand
cd ../client
npx jest src/utils/__tests__/autoRouteFiles.spec.ts src/utils/__tests__/validateFiles.spec.ts src/components/Chat/Input/Files/__tests__/AttachFileMenu.spec.tsx src/hooks/Files/__tests__/useFileHandling.test.ts src/hooks/SSE/__tests__/fileFallback.spec.ts src/hooks/SSE/__tests__/useSSE.spec.tsx src/hooks/SSE/__tests__/useResumableSSE.spec.ts src/hooks/SSE/__tests__/useEventHandlers.spec.ts --runInBand
```

Expected: every suite PASS with no open-handle warning.

- [ ] **Step 4: Run broad regression and production builds**

Run:

```powershell
npm run test:packages:data-provider
npm run test:packages:api
npm run test:api
npm run test:client
npm run build
npm run lint
npm run sort-imports:check
```

Expected: exit code 0 for every command. Specifically inspect regressions for File Search, Code Environment, SharePoint, retention, OpenAI Responses, title generation, web search, reasoning summaries, annotations, and image generation.

- [ ] **Step 5: Build the exact local overlay context**

Run from repository root:

```powershell
$Context = Join-Path $env:TEMP 'librechat-custom-v0.8.7-4'
Remove-Item -Recurse -Force -LiteralPath $Context -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Path $Context | Out-Null
Copy-Item -Recurse 'client/dist' "$Context/client-dist"
Copy-Item -Recurse 'packages/data-provider/dist' "$Context/data-provider-dist"
Copy-Item -Recurse 'packages/api/dist' "$Context/packages-api-dist"
Copy-Item -Recurse 'node_modules/@langchain/langgraph-checkpoint-mongodb' "$Context/langgraph-checkpoint-mongodb"
Copy-Item 'api/server/routes/keys.js' "$Context/keys.js"
Copy-Item 'api/server/controllers/agents/client.js' "$Context/client.js"
Copy-Item 'api/server/services/Files/process.js' "$Context/process.js"
Copy-Item 'api/app/clients/BaseClient.js' "$Context/BaseClient.js"
Copy-Item 'deploy/librechat-custom/Containerfile' "$Context/Containerfile"
Copy-Item 'deploy/librechat-custom/patch-responses-annotations.cjs' "$Context/patch-responses-annotations.cjs"
Copy-Item 'deploy/librechat-custom/verify-responses-annotations.cjs' "$Context/verify-responses-annotations.cjs"
docker build -f "$Context/Containerfile" -t librechat-custom:v0.8.7-4 $Context
docker save -o "$env:TEMP/librechat-custom-v0.8.7-4.tar" librechat-custom:v0.8.7-4
```

Expected: image build succeeds, its `RUN` layer prints `responses annotations compatibility verified`, and the tar exists.

- [ ] **Step 6: Upload the immutable image and compose override**

Run:

```powershell
$Key = "$HOME/.ssh/google_compute_engine"
scp -i $Key -o IdentitiesOnly=yes "$env:TEMP/librechat-custom-v0.8.7-4.tar" wwwlu@136.110.120.0:/tmp/librechat-custom-v0.8.7-4.tar
scp -i $Key -o IdentitiesOnly=yes 'deploy/librechat-custom/compose.cloud.yml' wwwlu@136.110.120.0:/tmp/compose.cloud.v0.8.7-4.yml
ssh -i $Key -o IdentitiesOnly=yes wwwlu@136.110.120.0 "sudo docker load -i /tmp/librechat-custom-v0.8.7-4.tar && sudo docker image inspect librechat-custom:v0.8.7-4 --format '{{.Id}}'"
```

Expected: `Loaded image: librechat-custom:v0.8.7-4` and one `sha256:` image ID.

- [ ] **Step 7: Back up and deploy atomically on the existing server**

Run:

```powershell
$Key = "$HOME/.ssh/google_compute_engine"
ssh -i $Key -o IdentitiesOnly=yes wwwlu@136.110.120.0 "set -e; stamp=20260718-single-attachment-v0.8.7-4; sudo mkdir -p /opt/librechat/backups/$stamp; sudo cp /opt/librechat/compose.cloud.yml /opt/librechat/backups/$stamp/compose.cloud.yml; sudo cp /opt/librechat/librechat.yaml /opt/librechat/backups/$stamp/librechat.yaml; sudo install -m 0644 /tmp/compose.cloud.v0.8.7-4.yml /opt/librechat/compose.cloud.yml; cd /opt/librechat; sudo docker compose -f docker-compose.yml -f compose.cloud.yml up -d --no-deps api; sudo docker inspect LibreChat --format '{{.Config.Image}}'"
```

Expected: final line is `librechat-custom:v0.8.7-4`. Do not alter MongoDB, Meilisearch, RAG, admin panel, Sub2API, or Nginx Proxy Manager services.

- [ ] **Step 8: Run production smoke and functional checks**

Run automated checks:

```powershell
$Key = "$HOME/.ssh/google_compute_engine"
ssh -i $Key -o IdentitiesOnly=yes wwwlu@136.110.120.0 "curl -fsS http://127.0.0.1:3080/api/config >/dev/null; sudo docker logs --since 5m LibreChat 2>&1 | tail -n 200"
curl.exe -fsS https://llm.webui123.xyz/api/config | Out-Null
```

Expected: both config requests succeed and logs contain no startup exception, unhandled rejection, secret, or repeated `FILE_INPUT_UNSUPPORTED` loop.

Using the deployed admin/user accounts, verify in order:

1. Select image + DOCX + text PDF together; one chip appears per file, image remains visual, DOCX is text-routed, PDF is native first.
2. With a provider that accepts `input_file`, PDF succeeds without a fallback toast.
3. With Sub2API configured to reject `input_file`, PDF produces exactly one `文件名：上传至提供商 -> 作为文本上传` warning and the response succeeds from extracted text.
4. Repeat with image + PDF; the fallback request still contains the image.
5. Force a second rejection; one normal error is shown, with no second toast or retry.
6. Confirm partial reasoning/text/tool output prevents fallback.
7. Confirm Stop, 401/403, 429, network loss, timeout, and 5xx do not trigger fallback.
8. Upload a scanned PDF without a text layer; native input may work, but rejection does not retry empty text and no OCR claim is shown.
9. Confirm File Search, Code Environment, SharePoint, permanent per-user keys, Chinese titles, automatic web search, reasoning summaries, model ordering, and `gpt-image-2` image generation still work.

- [ ] **Step 9: Exercise the rollback command without deleting the new image**

If any production check fails, run:

```powershell
$Key = "$HOME/.ssh/google_compute_engine"
ssh -i $Key -o IdentitiesOnly=yes wwwlu@136.110.120.0 "set -e; sudo cp /opt/librechat/backups/20260718-single-attachment-v0.8.7-4/compose.cloud.yml /opt/librechat/compose.cloud.yml; cd /opt/librechat; sudo docker compose -f docker-compose.yml -f compose.cloud.yml up -d --no-deps api; sudo docker inspect LibreChat --format '{{.Config.Image}}'; curl -fsS http://127.0.0.1:3080/api/config >/dev/null"
```

Expected: image returns to `librechat-custom:v0.8.7-3` and the local config request succeeds. Files uploaded under `v0.8.7-4` remain readable because `v0.8.7-3` ignores dormant text on original-source PDF rows.

## Plan Self-Review

- [x] **Spec coverage:** Tasks 1-2 cover one local entry, per-file mixed routing, capability filters, and unchanged explicit destinations. Tasks 3-6 cover one-row PDF dual representation, dormant first-attempt text, strict `400/415/422` classification, Agent propagation, and sanitized logs. Tasks 7-9 cover one toast, no duplicate messages, no retry loops, no fallback after output/abort/auth/rate/network/5xx, and both SSE transports. Task 10 covers immutable rollout, all existing custom features, and exact rollback.
- [x] **Placeholder scan:** Run `rg -n "TB[D]|TO[D]O|implement l[a]ter|fill i[n]|similar t[o]|appropriate error handlin[g]" docs/superpowers/plans/2026-07-17-single-attachment-auto-routing.md`; expected output is empty. Existing source comments quoted in explanations are not included in the plan.
- [x] **Type consistency:** `AUTO_UPLOAD_RESOURCE` is client-only; upload form `file_fallback=text` only prepares PDF text; chat retry uses `FileInputMode.TEXT_FALLBACK` plus `fileFallbackAttempted`; backend/client error code is exactly `ErrorTypes.FILE_INPUT_UNSUPPORTED`; no value is reused across those three boundaries.
- [x] **Security/data consistency:** Confirm ownership, tenant, retention, and one-file-row paths are unchanged; API keys and file text/bytes are absent from logs; no user document mutation or auth cache invalidation is introduced.
