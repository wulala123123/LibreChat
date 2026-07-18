import { ErrorTypes, FileInputMode } from 'librechat-data-provider';
import type { EventSubmission, TMessage, TSubmission } from 'librechat-data-provider';
import type { TranslationKeys } from '~/hooks/useLocalize';
import type { TShowToast } from '~/common';

type FallbackPayload = {
  code: ErrorTypes.FILE_INPUT_UNSUPPORTED;
  filenames: string[];
  status: number;
};

type CoordinatorParams = {
  data?: unknown;
  submission: EventSubmission;
  assistantOutputSeen: boolean;
  aborted: boolean;
  setSubmission: (submission: TSubmission) => void;
  setMessages: (messages: TMessage[]) => void;
  showToast: (toast: TShowToast) => void;
  localize: (key: TranslationKeys) => string;
};

const MAX_PARSE_DEPTH = 3;
const FALLBACK_STATUSES: ReadonlySet<number> = new Set([400, 415, 422]);

const isFallbackPayload = (value: unknown): value is FallbackPayload => {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  if (!('code' in value) || !('status' in value) || !('filenames' in value)) {
    return false;
  }
  if (
    value.code !== ErrorTypes.FILE_INPUT_UNSUPPORTED ||
    typeof value.status !== 'number' ||
    !FALLBACK_STATUSES.has(value.status) ||
    !Array.isArray(value.filenames) ||
    value.filenames.length === 0
  ) {
    return false;
  }
  return value.filenames.every(
    (filename: unknown) => typeof filename === 'string' && filename.trim().length > 0,
  );
};

const getNestedError = (value: object): unknown => {
  if ('text' in value && value.text != null) {
    return value.text;
  }
  if ('error' in value && value.error != null) {
    return value.error;
  }
  if ('message' in value && value.message != null) {
    return value.message;
  }
  return null;
};

const parseFallbackPayload = (data: unknown): FallbackPayload | null => {
  let value = data;
  for (let depth = 0; depth < MAX_PARSE_DEPTH; depth++) {
    if (isFallbackPayload(value)) {
      return value;
    }
    if (typeof value === 'string') {
      try {
        value = JSON.parse(value) as unknown;
        continue;
      } catch {
        return null;
      }
    }
    if (value == null || typeof value !== 'object' || Array.isArray(value)) {
      return null;
    }
    value = getNestedError(value);
  }
  return null;
};

const buildRetryMessages = (submission: EventSubmission, initialResponse: TMessage): TMessage[] => {
  const messages: TMessage[] = [];
  let includesUserMessage = false;

  for (const message of submission.messages) {
    if (message.messageId === initialResponse.messageId) {
      continue;
    }
    if (message.messageId === submission.userMessage.messageId) {
      if (!includesUserMessage) {
        messages.push(submission.userMessage);
        includesUserMessage = true;
      }
      continue;
    }
    messages.push(message);
  }

  if (!includesUserMessage) {
    messages.push(submission.userMessage);
  }
  messages.push(initialResponse);
  return messages;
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
  if (
    assistantOutputSeen ||
    aborted ||
    submission.fileFallbackAttempted === true ||
    submission.fileInputMode === FileInputMode.TEXT_FALLBACK
  ) {
    return false;
  }

  const fallback = parseFallbackPayload(data);
  if (!fallback) {
    return false;
  }

  const initialResponse: TMessage = {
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
  const retryMessages = buildRetryMessages(submission, initialResponse);

  setMessages(retryMessages);
  showToast({
    message: `${fallback.filenames.join(', ')}: ${localize('com_ui_upload_provider')} -> ${localize('com_ui_upload_ocr_text')}`,
    status: 'warning',
    duration: 5000,
  });
  setSubmission(retry);
  return true;
};
