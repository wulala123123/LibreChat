import { ErrorTypes, ContentTypes, FileInputMode, EModelEndpoint } from 'librechat-data-provider';
import type { EventSubmission, TMessage, TSubmission } from 'librechat-data-provider';
import type { TranslationKeys } from '~/hooks/useLocalize';
import type { TShowToast } from '~/common';
import { startFileFallback } from '../fileFallback';

const fallbackPayload = {
  code: ErrorTypes.FILE_INPUT_UNSUPPORTED,
  status: 400,
  filenames: ['report.pdf'],
};

const message = (
  messageId: string,
  text: string,
  isCreatedByUser: boolean,
  parentMessageId: string | null,
): TMessage => ({
  messageId,
  conversationId: 'conversation-1',
  parentMessageId,
  text,
  isCreatedByUser,
});

const priorMessage = message('prior', 'prior', false, 'prior-user');
const userMessage = message('user-1', 'summarize', true, 'prior');
const initialResponse: TMessage = {
  ...message('assistant-1', 'partial output', false, 'user-1'),
  content: [{ type: ContentTypes.TEXT, text: 'partial output' }],
  error: true,
  unfinished: true,
};

const buildSubmission = (overrides: Partial<EventSubmission> = {}): EventSubmission => ({
  messages: [priorMessage],
  userMessage,
  initialResponse,
  conversation: { conversationId: 'conversation-1' },
  endpointOption: { endpoint: EModelEndpoint.agents },
  isTemporary: false,
  clientTimestamp: '2026-07-18T00:00:00.000Z',
  manualSkills: ['summarize'],
  ...overrides,
});

const setup = () => ({
  setSubmission: jest.fn<void, [TSubmission]>(),
  setMessages: jest.fn<void, [TMessage[]]>(),
  showToast: jest.fn<void, [TShowToast]>(),
  localize: jest.fn<string, [TranslationKeys]>((key) => {
    if (key === 'com_ui_upload_provider') {
      return '上传至提供商';
    }
    if (key === 'com_ui_upload_ocr_text') {
      return '作为文本上传';
    }
    return key;
  }),
});

const expectNoSideEffects = (deps: ReturnType<typeof setup>) => {
  expect(deps.setMessages).not.toHaveBeenCalled();
  expect(deps.showToast).not.toHaveBeenCalled();
  expect(deps.setSubmission).not.toHaveBeenCalled();
  expect(deps.localize).not.toHaveBeenCalled();
};

const start = (
  data: unknown,
  submission: EventSubmission,
  deps: ReturnType<typeof setup>,
  gates: { assistantOutputSeen?: boolean; aborted?: boolean } = {},
) =>
  startFileFallback({
    data,
    submission,
    assistantOutputSeen: gates.assistantOutputSeen ?? false,
    aborted: gates.aborted ?? false,
    ...deps,
  });

describe('startFileFallback', () => {
  it('reuses the original turn without mutating it and performs each side effect once', () => {
    const deps = setup();
    const submission = buildSubmission();
    const originalMessages = submission.messages;
    const originalUserMessage = submission.userMessage;
    const originalInitialResponse = submission.initialResponse;
    const snapshot = JSON.stringify(submission);

    expect(start({ text: JSON.stringify(fallbackPayload) }, submission, deps)).toBe(true);

    expect(JSON.stringify(submission)).toBe(snapshot);
    expect(submission.messages).toBe(originalMessages);
    expect(submission.userMessage).toBe(originalUserMessage);
    expect(submission.initialResponse).toBe(originalInitialResponse);
    expect(deps.setMessages).toHaveBeenCalledTimes(1);
    expect(deps.showToast).toHaveBeenCalledTimes(1);
    expect(deps.setSubmission).toHaveBeenCalledTimes(1);

    const retryMessages = deps.setMessages.mock.calls[0][0];
    expect(retryMessages).toEqual([
      priorMessage,
      userMessage,
      {
        ...initialResponse,
        text: '',
        content: [],
        error: false,
        unfinished: false,
      },
    ]);
    expect(retryMessages).not.toBe(submission.messages);

    const retry = deps.setSubmission.mock.calls[0][0];
    expect(retry).toEqual({
      ...submission,
      initialResponse: retryMessages[2],
      fileInputMode: FileInputMode.TEXT_FALLBACK,
      fileFallbackAttempted: true,
    });
    expect(retry).not.toBe(submission);
    expect(retry.initialResponse).not.toBe(submission.initialResponse);
    expect(retry.userMessage).toBe(submission.userMessage);
    expect(retry.messages).toBe(submission.messages);
    expect(deps.showToast).toHaveBeenCalledWith({
      message: 'report.pdf: 上传至提供商 -> 作为文本上传',
      status: 'warning',
      duration: 5000,
    });
    expect(deps.localize.mock.calls).toEqual([
      ['com_ui_upload_provider'],
      ['com_ui_upload_ocr_text'],
    ]);
    expect(deps.setMessages.mock.invocationCallOrder[0]).toBeLessThan(
      deps.showToast.mock.invocationCallOrder[0],
    );
    expect(deps.showToast.mock.invocationCallOrder[0]).toBeLessThan(
      deps.setSubmission.mock.invocationCallOrder[0],
    );
  });

  it('does not duplicate a normal-turn user message already at the end', () => {
    const deps = setup();
    const submission = buildSubmission({ messages: [priorMessage, userMessage] });

    expect(start(fallbackPayload, submission, deps)).toBe(true);

    expect(deps.setMessages.mock.calls[0][0].map(({ messageId }) => messageId)).toEqual([
      'prior',
      'user-1',
      'assistant-1',
    ]);
  });

  it('does not duplicate the user or placeholder when retrying a regeneration', () => {
    const deps = setup();
    const otherPrior = message('other-prior', 'keep me', false, 'other-user');
    const submission = buildSubmission({
      isRegenerate: true,
      messages: [priorMessage, userMessage, otherPrior, initialResponse],
    });

    expect(start(fallbackPayload, submission, deps)).toBe(true);

    const retryMessages = deps.setMessages.mock.calls[0][0];
    expect(retryMessages.map(({ messageId }) => messageId)).toEqual([
      'prior',
      'user-1',
      'other-prior',
      'assistant-1',
    ]);
    expect(retryMessages.filter(({ messageId }) => messageId === 'user-1')).toHaveLength(1);
    expect(retryMessages.filter(({ messageId }) => messageId === 'assistant-1')).toHaveLength(1);
    expect(retryMessages[2]).toBe(otherPrior);
    expect(retryMessages[3]).toEqual(
      expect.objectContaining({ text: '', content: [], error: false, unfinished: false }),
    );
  });

  it('deduplicates only matching message ids and preserves distinct prior messages in order', () => {
    const deps = setup();
    const sameTextPrior = message('distinct-prior', userMessage.text, true, 'prior');
    const duplicateUser = { ...userMessage, text: 'stale copy' };
    const duplicateResponse = { ...initialResponse, text: 'stale response' };
    const submission = buildSubmission({
      isRegenerate: true,
      messages: [priorMessage, duplicateUser, sameTextPrior, userMessage, duplicateResponse],
    });

    expect(start(fallbackPayload, submission, deps)).toBe(true);

    const retryMessages = deps.setMessages.mock.calls[0][0];
    expect(retryMessages.map(({ messageId }) => messageId)).toEqual([
      'prior',
      'user-1',
      'distinct-prior',
      'assistant-1',
    ]);
    expect(retryMessages[1]).toBe(userMessage);
    expect(retryMessages[2]).toBe(sameTextPrior);
  });

  it.each([
    ['already attempted', { fileFallbackAttempted: true }, false, false],
    ['assistant output seen', {}, true, false],
    ['aborted', {}, false, true],
    ['already in fallback mode', { fileInputMode: FileInputMode.TEXT_FALLBACK }, false, false],
  ])(
    'rejects %s before producing side effects',
    (_label, overrides, assistantOutputSeen, aborted) => {
      const deps = setup();
      const submission = buildSubmission(overrides);

      expect(start(fallbackPayload, submission, deps, { assistantOutputSeen, aborted })).toBe(
        false,
      );
      expectNoSideEffects(deps);
    },
  );

  it.each([
    ['direct payload', fallbackPayload],
    ['text payload', { text: fallbackPayload }],
    ['error payload', { error: fallbackPayload }],
    ['message payload', { message: fallbackPayload }],
    ['nested error/message payload', { error: { message: fallbackPayload } }],
    ['JSON text payload', { text: JSON.stringify(fallbackPayload) }],
    ['double JSON payload', JSON.stringify(JSON.stringify(fallbackPayload))],
  ])('accepts %s within the three-level parser boundary', (_label, data) => {
    const deps = setup();

    expect(start(data, buildSubmission(), deps)).toBe(true);
    expect(deps.setSubmission).toHaveBeenCalledTimes(1);
  });

  it.each([400, 415, 422])('accepts eligible HTTP status %s', (status) => {
    const deps = setup();

    expect(start({ ...fallbackPayload, status }, buildSubmission(), deps)).toBe(true);
    expect(deps.setSubmission).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['401 text', '401 unauthorized'],
    ['429 text', '429 rate limited'],
    ['network text', 'network error'],
    ['generic 500 text', '500 provider failed'],
    ['auth object', { status: 401, message: 'unauthorized' }],
    ['rate-limit object', { status: 429, message: 'rate limited' }],
    ['network object', { error: { message: 'socket closed' } }],
    ['5xx without code', { status: 500, message: 'provider failed' }],
    ['internal code with 500', { ...fallbackPayload, status: 500 }],
    ['numeric string status', { ...fallbackPayload, status: '400' }],
    ['wrong code', { ...fallbackPayload, code: ErrorTypes.INVALID_REQUEST }],
    ['empty filenames', { ...fallbackPayload, filenames: [] }],
    ['empty filename', { ...fallbackPayload, filenames: [''] }],
    ['blank filename', { ...fallbackPayload, filenames: ['   '] }],
    ['non-string filename', { ...fallbackPayload, filenames: ['report.pdf', 1] }],
    ['malformed JSON', '{"code":'],
    ['null', null],
    ['array', [fallbackPayload]],
    ['primitive number', 400],
    ['null chain', { text: { error: null } }],
    ['more than three levels', { text: { error: { message: fallbackPayload } } }],
  ])('rejects %s with zero side effects', (_label, data) => {
    const deps = setup();

    expect(start(data, buildSubmission(), deps)).toBe(false);
    expectNoSideEffects(deps);
  });

  it('keeps multiple filenames in their server-provided order', () => {
    const deps = setup();
    const data = {
      ...fallbackPayload,
      status: 422,
      filenames: ['appendix.pdf', 'report.pdf', 'notes.pdf'],
    };

    expect(start(data, buildSubmission(), deps)).toBe(true);
    expect(deps.showToast).toHaveBeenCalledWith({
      message: 'appendix.pdf, report.pdf, notes.pdf: 上传至提供商 -> 作为文本上传',
      status: 'warning',
      duration: 5000,
    });
  });
});
