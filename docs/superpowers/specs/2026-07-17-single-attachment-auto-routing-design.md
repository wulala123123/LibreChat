# Single Attachment Auto-Routing Design

## Summary

Replace the two primary chat attachment choices, "Upload to Provider" and "Upload as Text," with one "Upload Files or Images" action. LibreChat will choose the delivery mode per file: visual media stays provider-native, ordinary documents are converted to text, and PDFs use provider-native input with one text fallback when an OpenAI-compatible provider explicitly rejects file input.

The design follows LobeHub's single-entry upload experience while preserving LibreChat's stronger native-PDF path. File Search and Code Environment remain separate explicit destinations.

## Goals

- Present one primary attachment action for normal chat uploads.
- Route mixed selections per file rather than applying one mode to the whole picker selection.
- Send images as original visual inputs when the selected model can receive them.
- Extract text from Word, spreadsheet, presentation, plain-text, and other parser-supported documents.
- Send PDFs as native provider files when the endpoint supports documents.
- Prepare PDF text during upload so a provider rejection can be retried without another user upload.
- Retry a rejected native PDF exactly once, only before any assistant output is produced.
- Tell the user when the request was retried with extracted text.
- Preserve current per-user keys, model ordering, web search, reasoning summaries, image generation, File Search, and Code Environment behavior.

## Non-Goals

- Do not add OCR for scanned PDFs that contain no text layer.
- Do not retry authentication, authorization, rate-limit, network, timeout, or provider 5xx errors.
- Do not retry after reasoning, text, a tool call, or any other assistant content has streamed.
- Do not send both native PDF content and extracted PDF text in the same model request.
- Do not change agent-level persistent File Context resources.
- Do not change the upload behavior of File Search or Code Environment.

## Current Behavior

`AttachFileMenu` chooses one `tool_resource` value before the file picker opens. Every file in that selection therefore follows the same route:

- no `tool_resource`: provider-native image/document upload;
- `context`: document parser, OCR, speech-to-text, or plain-text extraction;
- `file_search`: vector indexing;
- `execute_code`: code-environment upload.

This exposes implementation detail to users and makes a mixed image/document selection impossible to route optimally.

## Considered Approaches

### 1. LobeHub-Equivalent Text Routing

Send images natively and convert every document, including PDF, to text.

Advantages:

- Smallest implementation.
- Does not depend on OpenAI-compatible `input_file` support.

Disadvantages:

- Loses PDF page layout, diagrams, and embedded images.
- Does not use the native PDF support already present in LibreChat.

### 2. Static Capability Configuration

Add an administrator allowlist describing which endpoints accept native PDF input.

Advantages:

- No runtime retry.
- Predictable request count.

Disadvantages:

- Requires maintenance whenever a gateway, model, or provider changes.
- Cannot detect a gateway that advertises Responses compatibility but omits file support.

### 3. Native PDF With Text Fallback

Prepare both representations at upload time, send only the native PDF initially, and retry once with extracted text after an eligible provider rejection.

Advantages:

- Preserves PDF visual understanding when supported.
- Recovers automatically from incomplete Responses implementations such as gateways that omit `input_file` support.
- Keeps one upload action.

Disadvantages:

- Requires a coordinated upload representation, structured error classification, and retry state.
- A rejected first request adds latency, though it should not consume completion tokens.

This is the selected approach.

## User Experience

### Menu

The normal attachment menu contains one primary action using the existing `com_ui_upload_files` localization key ("Upload files" / "上传文件"). It replaces only the provider/context pair. File Search, Code Environment, and SharePoint nesting remain available under their existing capability and permission rules.

The picker accept filter is the union of:

- file types the current provider can receive natively; and
- file types the configured context parser can convert to text.

Unsupported files continue to use the existing validation error.

### Automatic Routing

Each selected file is classified independently:

| File kind | Primary route | Fallback |
| --- | --- | --- |
| Image | Provider-native visual input | None |
| PDF with document-capable endpoint | Provider-native document input | Extracted text |
| PDF without document-capable endpoint | Extracted text | None |
| Parser-supported document or text file | Extracted text | None |
| Audio/video supported by the endpoint | Existing provider-native media path | None |
| Unsupported type | Reject during validation | None |

If context extraction is disabled but the provider supports the selected document type, the file stays provider-native. If neither route can handle the type, validation rejects it.

### Fallback Notice

When a native PDF request starts its text fallback, the client shows one warning toast equivalent to:

> The current provider rejected native PDF input. Retrying with extracted text.

The notice is not persisted as assistant content. To keep the current Chinese deployment localized without modifying generated locale files, the toast composes the existing `com_ui_upload_provider` and `com_ui_upload_ocr_text` labels as `filename: Upload to Provider -> Upload as Text` ("文件名：上传至提供商 -> 作为文本上传"). No new translation key is required.

## Upload Architecture

### Auto-Routing Marker

The UI passes an internal auto-routing marker to the shared file handling hook. It is not an `EToolResources` value and is never persisted as an agent tool resource.

`handleFiles` resolves a route for each file. A mixed selection is split logically while retaining the original order and the existing one-chip-per-file UI.

### PDF Dual Representation

For a PDF eligible for native provider input, the upload service:

1. stores the original PDF through the normal message-attachment path;
2. runs the existing document parser during the same upload operation;
3. stores extracted plain text in the existing `File.text` field with `textFormat: 'text'`;
4. keeps `File.source` as the original storage source rather than `FileSources.text`.

Keeping the original source is important: `extractFileContext` currently injects text only for `FileSources.text`, so the first request contains the native PDF without duplicating its extracted text.

If extraction fails, the original PDF upload can still succeed. The file is marked as having no usable fallback and a later native-input rejection is returned normally instead of retrying with empty content.

The extracted fallback is subject to the existing parser, storage-size, retention, ownership, and tenant rules. No second visible file record or attachment chip is created.

### Text-Routed Documents

Non-PDF documents selected through the unified action use the existing `context` upload path. Their stored source remains `FileSources.text`, and existing token limiting and message-context formatting remain authoritative.

## Request And Retry Flow

### First Attempt

The first request treats hybrid PDFs exactly like current provider uploads. `processAttachments` emits native document blocks, and the stored fallback text remains dormant.

### Error Classification

The backend normalizes an upstream error to the internal code `FILE_INPUT_UNSUPPORTED` only when all conditions hold:

- the upstream status is 400, 415, or 422;
- the request contains at least one hybrid PDF with non-empty fallback text; and
- the structured error code or normalized message identifies unsupported or invalid file/document/PDF input, including `input_file` or `file_data` rejection.

Message matching is a compatibility fallback after structured error fields. It must not match generic `invalid_request_error` by itself.

### Retry Coordination

The shared client chat error coordinator handles `FILE_INPUT_UNSUPPORTED` for both direct OpenAI chats and Agent chats:

1. verify that no assistant reasoning, text, tool call, or other content was accepted;
2. verify that the turn has not already attempted file fallback;
3. show the localized fallback toast;
4. resubmit the same user turn and attachment IDs with `fileInputMode: 'text_fallback'` and `fileFallbackAttempted: true`;
5. reuse or replace the failed assistant placeholder so no duplicate user or assistant message remains.

The retry flag is request-scoped and is not stored in conversation settings.

On the fallback request, shared attachment processing:

- excludes eligible PDFs from native document blocks;
- formats their stored `text` through the existing file-context token limiter;
- preserves images and other native media in the same turn;
- rejects a second fallback attempt.

## Streaming And Safety Rules

- A fallback may start only while the failed response has no user-visible or tool content.
- The original error event is suppressed only when the fallback request actually starts.
- Abort or Stop cancels the retry and is never converted into fallback.
- Each turn can make at most one fallback request.
- Authentication and API keys are reused through the normal per-user key path and never added to file metadata or logs.
- Logs record endpoint, model, status, normalized error code, and fallback decision, but never file bytes, extracted content, or API keys.
- Existing file ownership and tenant checks apply to both representations because they share one file record.

## Compatibility

- Existing files without fallback text behave exactly as before.
- Existing conversations and message attachments require no migration.
- Provider-native PDF remains the first choice for OpenAI Responses-compatible endpoints.
- Non-Responses providers retain their existing document encoders when they are marked document-capable.
- Agent, direct OpenAI, SharePoint, File Search, and Code Environment uploads retain their current permission checks.
- The feature does not mutate user documents and therefore does not require auth user cache invalidation.

## Testing Strategy

### Frontend Unit Tests

- The menu shows one normal upload action instead of separate provider/context actions.
- File Search and Code Environment entries remain unchanged.
- Mixed image, PDF, and DOCX selection resolves to native image, hybrid PDF, and text DOCX routes.
- Provider/context capability combinations produce the documented accept filter and validation behavior.
- `FILE_INPUT_UNSUPPORTED` retries once, reuses the turn, and shows one toast.
- A second rejection, streamed content, abort, authentication error, rate limit, network error, and provider 5xx do not retry.

### Backend Unit Tests

- Hybrid PDF upload persists original storage metadata plus plain fallback text on one file record.
- Parser failure leaves a valid native PDF record without a fallback.
- First-attempt extraction does not inject fallback text.
- Text-fallback mode removes native PDF blocks and injects token-limited extracted text.
- Mixed PDF/image requests retain image content on fallback.
- Structured and message-based error classifiers accept only the intended 400/415/422 file-input failures.
- Keys, file content, and file bytes do not appear in fallback logs.

### Regression Tests

- Existing provider upload, context upload, File Search, Code Environment, SharePoint, file retention, and attachment history suites pass.
- Existing OpenAI Responses, AgentClient, title generation, web search, reasoning summary, and image-generation tests pass.

### Deployment Verification

After building a new versioned overlay image:

1. upload an image and confirm the model receives visual input;
2. upload DOCX and confirm extracted text is available;
3. upload a text PDF and confirm native PDF input succeeds when supported;
4. simulate or configure an `input_file` rejection and confirm one text retry plus one toast;
5. confirm no duplicate messages and no second retry;
6. confirm scanned PDF behavior remains explicitly unsupported without OCR;
7. run the existing production checks for permanent keys, Chinese titles, search, reasoning, model ordering, and image generation.

## Rollout And Rollback

The change ships in a new immutable custom image tag. Database schema migration is not required because the fallback reuses the existing optional `text` and `textFormat` fields.

Rollback replaces only the API image with the previous known-good tag. Files uploaded while the feature was active remain readable by the previous version: it ignores dormant text on original-source PDF records and continues to use the original attachment.
