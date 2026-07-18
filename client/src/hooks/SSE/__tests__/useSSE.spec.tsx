import { act, renderHook } from '@testing-library/react';
import {
  ErrorTypes,
  StepEvents,
  UsageEvents,
  ApprovalEvents,
  FileInputMode,
  EModelEndpoint,
} from 'librechat-data-provider';
import type { EventSubmission, TMessage, TSubmission } from 'librechat-data-provider';

type SSEEvent = Partial<Pick<MessageEvent, 'data'>> & { responseCode?: number };
type SSEEventListener = (event: SSEEvent) => void | Promise<void>;

interface MockSSEInstance {
  addEventListener: jest.Mock<void, [string, SSEEventListener]>;
  stream: jest.Mock<void, []>;
  close: jest.Mock<void, []>;
  dispatchEvent: jest.Mock<boolean, [Event]>;
  headers: Record<string, string>;
  readyState: number;
  listeners: Map<string, SSEEventListener>;
  emit: (event: string, data?: SSEEvent) => Promise<void>;
}

const mockSSEInstances: MockSSEInstance[] = [];

jest.mock('sse.js', () => ({
  SSE: jest.fn().mockImplementation(() => {
    const listeners = new Map<string, SSEEventListener>();
    const instance: MockSSEInstance = {
      addEventListener: jest.fn((event: string, listener: SSEEventListener) => {
        listeners.set(event, listener);
      }),
      stream: jest.fn(() => {
        instance.readyState = 1;
      }),
      close: jest.fn(() => {
        instance.readyState = 2;
      }),
      dispatchEvent: jest.fn((event: Event) => {
        void listeners.get(event.type)?.({ data: '' });
        return true;
      }),
      headers: {},
      readyState: 0,
      listeners,
      emit: async (event: string, data: SSEEvent = {}) => {
        await listeners.get(event)?.({ data: '', ...data });
      },
    };
    mockSSEInstances.push(instance);
    return instance;
  }),
}));

const mockActiveRunAtom = { key: 'activeRun' };
const mockAbortScrollAtom = { key: 'abortScroll' };
const mockSubmissionAtom = { key: 'submission' };
const mockShowStopButtonAtom = { key: 'showStopButton' };
const mockSetActiveRun = jest.fn();
const mockSetAbortScroll = jest.fn();
const mockSetSubmission = jest.fn<void, [TSubmission]>();
const mockSetShowStopButton = jest.fn();
const mockUseSetRecoilState = jest.fn((atom: object) => {
  if (atom === mockActiveRunAtom) {
    return mockSetActiveRun;
  }
  if (atom === mockAbortScrollAtom) {
    return mockSetAbortScroll;
  }
  if (atom === mockSubmissionAtom) {
    return mockSetSubmission;
  }
  if (atom === mockShowStopButtonAtom) {
    return mockSetShowStopButton;
  }
  return jest.fn();
});

jest.mock('recoil', () => ({
  ...jest.requireActual('recoil'),
  useSetRecoilState: (atom: object) => mockUseSetRecoilState(atom),
}));

jest.mock('~/store', () => ({
  __esModule: true,
  default: {
    activeRunFamily: jest.fn(() => mockActiveRunAtom),
    abortScrollFamily: jest.fn(() => mockAbortScrollAtom),
    submissionByIndex: jest.fn(() => mockSubmissionAtom),
    showStopButtonByIndex: jest.fn(() => mockShowStopButtonAtom),
  },
}));

const mockShowToast = jest.fn();

jest.mock('@librechat/client', () => ({
  useToastContext: () => ({ showToast: mockShowToast }),
}));

const mockLocalize = jest.fn((key: string) => {
  if (key === 'com_ui_upload_provider') {
    return '上传至提供商';
  }
  if (key === 'com_ui_upload_ocr_text') {
    return '作为文本上传';
  }
  return key;
});

jest.mock('~/hooks/useLocalize', () => ({
  __esModule: true,
  default: () => mockLocalize,
}));

jest.mock('~/hooks/AuthContext', () => ({
  useAuthContext: () => ({ token: 'test-token', isAuthenticated: true }),
}));

const mockBalanceRefetch = jest.fn();

jest.mock('~/data-provider', () => ({
  useGetStartupConfig: () => ({ data: { balance: { enabled: false } } }),
  useGetUserBalance: () => ({ refetch: mockBalanceRefetch }),
}));

const mockRefreshToken = jest.fn();
const mockDispatchTokenUpdatedEvent = jest.fn();

jest.mock('librechat-data-provider', () => {
  const actual = jest.requireActual('librechat-data-provider');
  return {
    ...actual,
    createPayload: jest.fn(() => ({
      payload: { model: 'gpt-5.6-sol' },
      server: '/api/agents/chat',
    })),
    removeNullishValues: jest.fn((value: object) => value),
    request: {
      refreshToken: () => mockRefreshToken(),
      dispatchTokenUpdatedEvent: (token: string) => mockDispatchTokenUpdatedEvent(token),
    },
  };
});

const mockClearStepMaps = jest.fn();
const mockStepHandler = jest.fn();
const mockSyncHandler = jest.fn();
const mockFinalHandler = jest.fn();
const mockErrorHandler = jest.fn();
const mockMessageHandler = jest.fn();
const mockContentHandler = jest.fn();
const mockCreatedHandler = jest.fn();
const mockTitleHandler = jest.fn();
const mockSyncStepMessage = jest.fn();
const mockAttachmentHandler = jest.fn();
const mockAbortConversation = jest.fn().mockResolvedValue(undefined);
const mockResetContentHandler = jest.fn();

jest.mock('~/hooks/SSE/useEventHandlers', () => ({
  __esModule: true,
  default: jest.fn(() => ({
    stepHandler: mockStepHandler,
    syncHandler: mockSyncHandler,
    finalHandler: mockFinalHandler,
    errorHandler: mockErrorHandler,
    clearStepMaps: mockClearStepMaps,
    messageHandler: mockMessageHandler,
    contentHandler: mockContentHandler,
    createdHandler: mockCreatedHandler,
    titleHandler: mockTitleHandler,
    syncStepMessage: mockSyncStepMessage,
    attachmentHandler: mockAttachmentHandler,
    abortConversation: mockAbortConversation,
    resetContentHandler: mockResetContentHandler,
  })),
}));

const mockContextHandler = jest.fn();
const mockUsageHandler = jest.fn();
const mockTapStream = jest.fn();
const mockTapContent = jest.fn();
const mockFinalizeUsage = jest.fn();
const mockResetLive = jest.fn();
const mockAttributePending = jest.fn();
const mockBackfillUsage = jest.fn();
const mockSeedLive = jest.fn();

jest.mock('~/hooks/SSE/useUsageHandler', () => ({
  __esModule: true,
  default: jest.fn(() => ({
    contextHandler: mockContextHandler,
    usageHandler: mockUsageHandler,
    tapStream: mockTapStream,
    tapContent: mockTapContent,
    finalizeUsage: mockFinalizeUsage,
    resetLive: mockResetLive,
    attributePending: mockAttributePending,
    backfillUsage: mockBackfillUsage,
    seedLive: mockSeedLive,
  })),
}));

import useSSE from '~/hooks/SSE/useSSE';

const priorMessage: TMessage = {
  messageId: 'prior-assistant',
  conversationId: 'conversation-1',
  parentMessageId: 'prior-user',
  text: 'Earlier answer',
  isCreatedByUser: false,
};

const userMessage: TMessage = {
  messageId: 'user-1',
  conversationId: 'conversation-1',
  parentMessageId: 'prior-assistant',
  text: 'Summarize the PDF',
  isCreatedByUser: true,
};

const initialResponse: TMessage = {
  messageId: 'assistant-1',
  conversationId: 'conversation-1',
  parentMessageId: 'user-1',
  text: '',
  isCreatedByUser: false,
};

const buildSubmission = (overrides: Partial<EventSubmission> = {}): EventSubmission => ({
  messages: [priorMessage],
  userMessage,
  initialResponse,
  conversation: { conversationId: 'conversation-1' },
  endpointOption: { endpoint: EModelEndpoint.agents },
  isTemporary: false,
  clientTimestamp: '2026-07-18T00:00:00.000Z',
  ...overrides,
});

const mockSetMessages = jest.fn<void, [TMessage[]]>();
const mockGetMessages = jest.fn<TMessage[], []>(() => []);
const mockSetConversation = jest.fn();
const mockSetIsSubmitting = jest.fn();
const mockNewConversation = jest.fn();

const chatHelpers = {
  setMessages: mockSetMessages,
  getMessages: mockGetMessages,
  setConversation: mockSetConversation,
  setIsSubmitting: mockSetIsSubmitting,
  newConversation: mockNewConversation,
};

const fallbackPayload = {
  code: ErrorTypes.FILE_INPUT_UNSUPPORTED,
  status: 400,
  filenames: ['report.pdf'],
};

const errorEvent = (payload: object, responseCode?: number): SSEEvent => ({
  data: JSON.stringify(payload),
  responseCode,
});

const renderStream = (submission = buildSubmission()) => {
  const hook = renderHook(() => useSSE(submission, chatHelpers));
  const sse = mockSSEInstances[mockSSEInstances.length - 1];
  expect(sse).toBeDefined();
  return { ...hook, sse };
};

const emit = async (sse: MockSSEInstance, event: string, data?: SSEEvent) => {
  await act(async () => {
    await sse.emit(event, data);
  });
};

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  mockSSEInstances.length = 0;
  mockGetMessages.mockReturnValue([]);
  mockAbortConversation.mockResolvedValue(undefined);
  mockRefreshToken.mockRejectedValue(new Error('refresh failed'));
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('useSSE file fallback', () => {
  it('replaces a pre-output unsupported PDF run and closes the old stream', async () => {
    const { sse, unmount } = renderStream();

    await emit(sse, 'error', errorEvent(fallbackPayload));

    expect(mockSetMessages).toHaveBeenCalledTimes(1);
    expect(mockShowToast).toHaveBeenCalledTimes(1);
    expect(mockSetSubmission).toHaveBeenCalledTimes(1);
    expect(mockSetSubmission).toHaveBeenCalledWith(
      expect.objectContaining({
        fileInputMode: FileInputMode.TEXT_FALLBACK,
        fileFallbackAttempted: true,
      }),
    );
    expect(sse.close).toHaveBeenCalledTimes(1);
    expect(mockErrorHandler).not.toHaveBeenCalled();
    expect(mockSetSubmission.mock.invocationCallOrder[0]).toBeLessThan(
      sse.close.mock.invocationCallOrder[0],
    );

    unmount();
  });

  it('ignores duplicate eligible errors from the closed fallback stream', async () => {
    const { sse, unmount } = renderStream();

    await emit(sse, 'error', errorEvent(fallbackPayload));
    await emit(sse, 'error', errorEvent(fallbackPayload));

    expect(mockSetMessages).toHaveBeenCalledTimes(1);
    expect(mockShowToast).toHaveBeenCalledTimes(1);
    expect(mockSetSubmission).toHaveBeenCalledTimes(1);
    expect(sse.close).toHaveBeenCalledTimes(1);
    expect(mockErrorHandler).not.toHaveBeenCalled();

    unmount();
  });

  it('uses the generic error path for a second rejection', async () => {
    const { sse, unmount } = renderStream(buildSubmission({ fileFallbackAttempted: true }));

    await emit(sse, 'error', errorEvent(fallbackPayload));

    expect(mockErrorHandler).toHaveBeenCalledTimes(1);
    expect(mockSetSubmission).not.toHaveBeenCalled();
    expect(mockShowToast).not.toHaveBeenCalled();

    unmount();
  });

  const outputCases: Array<{
    name: string;
    event: string;
    payload: object;
    handler: jest.Mock;
  }> = [
    {
      name: 'attachment',
      event: 'attachment',
      payload: { attachment: { file_id: 'file-1' } },
      handler: mockAttachmentHandler,
    },
    {
      name: 'approval',
      event: 'message',
      payload: { event: ApprovalEvents.ON_PENDING_ACTION, data: { actionId: 'action-1' } },
      handler: mockGetMessages,
    },
    {
      name: 'message delta',
      event: 'message',
      payload: { event: StepEvents.ON_MESSAGE_DELTA, data: { delta: { content: [] } } },
      handler: mockStepHandler,
    },
    {
      name: 'reasoning delta',
      event: 'message',
      payload: { event: StepEvents.ON_REASONING_DELTA, data: { delta: { content: [] } } },
      handler: mockStepHandler,
    },
    {
      name: 'tool step',
      event: 'message',
      payload: { event: StepEvents.ON_RUN_STEP, data: { id: 'step-1' } },
      handler: mockStepHandler,
    },
    {
      name: 'empty content protocol event',
      event: 'message',
      payload: { type: 'text', text: '', index: 0 },
      handler: mockContentHandler,
    },
    {
      name: 'legacy text',
      event: 'message',
      payload: { message: {}, text: 'answer' },
      handler: mockMessageHandler,
    },
    {
      name: 'legacy response',
      event: 'message',
      payload: { message: {}, response: ' ' },
      handler: mockMessageHandler,
    },
  ];

  it.each(outputCases)('does not retry after $name output', async ({ event, payload, handler }) => {
    const { sse, unmount } = renderStream();

    await emit(sse, event, { data: JSON.stringify(payload) });
    expect(handler).toHaveBeenCalled();
    await emit(sse, 'error', errorEvent(fallbackPayload));

    expect(mockErrorHandler).toHaveBeenCalledTimes(1);
    expect(mockSetSubmission).not.toHaveBeenCalled();
    expect(mockShowToast).not.toHaveBeenCalled();

    unmount();
  });

  it('keeps fallback eligible after metadata and an empty legacy keepalive', async () => {
    const { sse, unmount } = renderStream();

    await emit(sse, 'open');
    await emit(sse, 'message', { data: JSON.stringify({ created: true, message: {} }) });
    await emit(sse, 'message', { data: JSON.stringify({ event: 'title' }) });
    await emit(sse, 'message', {
      data: JSON.stringify({ event: UsageEvents.ON_CONTEXT_USAGE, data: {} }),
    });
    await emit(sse, 'message', {
      data: JSON.stringify({ event: UsageEvents.ON_TOKEN_USAGE, data: {} }),
    });
    await emit(sse, 'message', { data: JSON.stringify({ sync: true }) });
    await emit(sse, 'message', { data: JSON.stringify({ message: {}, text: '' }) });

    expect(mockSetAbortScroll).toHaveBeenCalledWith(false);
    expect(mockCreatedHandler).toHaveBeenCalledTimes(1);
    expect(mockTitleHandler).toHaveBeenCalledTimes(1);
    expect(mockContextHandler).toHaveBeenCalledTimes(1);
    expect(mockUsageHandler).toHaveBeenCalledTimes(1);
    expect(mockSyncHandler).toHaveBeenCalledTimes(1);
    expect(mockMessageHandler).toHaveBeenCalledWith('', expect.any(Object));

    await emit(sse, 'error', errorEvent(fallbackPayload));

    expect(mockSetSubmission).toHaveBeenCalledTimes(1);
    expect(mockErrorHandler).not.toHaveBeenCalled();

    unmount();
  });

  it('does not retry after a final event', async () => {
    const { sse, unmount } = renderStream();

    await emit(sse, 'message', { data: JSON.stringify({ final: true }) });
    expect(mockFinalHandler).toHaveBeenCalledTimes(1);
    await emit(sse, 'error', errorEvent(fallbackPayload));

    expect(mockErrorHandler).toHaveBeenCalledTimes(1);
    expect(mockSetSubmission).not.toHaveBeenCalled();
    expect(mockShowToast).not.toHaveBeenCalled();

    unmount();
  });

  it('does not retry after cancel even if an eligible error arrives later', async () => {
    const { sse, unmount } = renderStream();

    await emit(sse, 'cancel');
    await emit(sse, 'error', errorEvent(fallbackPayload));

    expect(mockAbortConversation).toHaveBeenCalledTimes(1);
    expect(mockErrorHandler).toHaveBeenCalledTimes(1);
    expect(mockSetSubmission).not.toHaveBeenCalled();
    expect(mockShowToast).not.toHaveBeenCalled();

    unmount();
  });

  it('marks cleanup aborted before closing and dispatching cancel', async () => {
    const { sse, unmount } = renderStream();

    unmount();

    expect(sse.close).toHaveBeenCalledTimes(1);
    expect(sse.dispatchEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'cancel' }));
    await emit(sse, 'error', errorEvent(fallbackPayload));
    expect(mockSetSubmission).not.toHaveBeenCalled();
    expect(mockShowToast).not.toHaveBeenCalled();
  });

  it.each([
    ['malformed', { data: '{not-json' }],
    ['rate limit', errorEvent({ ...fallbackPayload, status: 429 }, 429)],
    ['network', { data: '', responseCode: 0 }],
    ['server failure', errorEvent({ ...fallbackPayload, status: 500 }, 500)],
    ['unrelated client error', errorEvent({ code: 'UNKNOWN', status: 400 }, 400)],
  ])('keeps the generic path for %s errors', async (_name, event) => {
    const { sse, unmount } = renderStream();

    await emit(sse, 'error', event);

    expect(mockErrorHandler).toHaveBeenCalledTimes(1);
    expect(mockSetSubmission).not.toHaveBeenCalled();
    expect(mockShowToast).not.toHaveBeenCalled();

    unmount();
  });

  it('keeps a failed 401 refresh on the generic error path', async () => {
    const { sse, unmount } = renderStream();

    await emit(sse, 'error', errorEvent(fallbackPayload, 401));

    expect(mockRefreshToken).toHaveBeenCalledTimes(1);
    expect(mockErrorHandler).toHaveBeenCalledTimes(1);
    expect(mockSetSubmission).not.toHaveBeenCalled();

    unmount();
  });

  it('refreshes a 401 and continues the same stream without error or retry', async () => {
    mockRefreshToken.mockResolvedValue({ token: 'refreshed-token' });
    const { sse, unmount } = renderStream();

    await emit(sse, 'error', errorEvent(fallbackPayload, 401));

    expect(sse.headers).toEqual({
      'Content-Type': 'application/json',
      Authorization: 'Bearer refreshed-token',
    });
    expect(mockDispatchTokenUpdatedEvent).toHaveBeenCalledWith('refreshed-token');
    expect(sse.stream).toHaveBeenCalledTimes(2);
    expect(mockErrorHandler).not.toHaveBeenCalled();
    expect(mockSetSubmission).not.toHaveBeenCalled();

    unmount();
  });
});
