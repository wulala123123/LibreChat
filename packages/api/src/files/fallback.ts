import { ErrorTypes, FileInputMode, FileSources } from 'librechat-data-provider';
import type { IMongoFile } from '@librechat/data-schemas';

type ErrorLike = {
  name?: string;
  status?: number | string;
  statusCode?: number | string;
  code?: string;
  message?: string;
  error?: ErrorLike | string;
  cause?: ErrorLike | string;
  response?: {
    status?: number | string;
    data?: ErrorLike | string;
  };
};

type NormalizeParams = {
  error: unknown;
  attachments?: IMongoFile[];
  assistantOutputSeen: boolean;
  fileInputMode?: FileInputMode;
};

const ELIGIBLE_STATUSES = new Set([400, 415, 422]);
const ELIGIBLE_CODES = new Set([
  'unsupported_file',
  'unsupported_file_type',
  'invalid_file',
  'invalid_file_type',
  'invalid_input_file',
  'file_input_unsupported',
]);
const TRANSPORT_CODES = new Set([
  'abort_err',
  'eai_again',
  'econnaborted',
  'econnrefused',
  'econnreset',
  'enotfound',
  'err_aborted',
  'err_canceled',
  'err_network',
  'etimedout',
]);
const TRANSPORT_NAMES = new Set(['aborterror', 'networkerror', 'timeouterror']);
const TRANSPORT_MESSAGE =
  /\b(?:network[ _-]+(?:error|failure)|request[ _-]+(?:abort(?:ed)?|timeout)|timed?[ _-]+out)\b/i;
const FILE_REFERENCE =
  /(?:\binput_file\b|\bfile_data\b|\b(?:file|document|pdf)[ _-]?(?:input|upload|content)\b)/i;
const REJECTION =
  /(?:\b(?:unsupported|invalid|unknown|unrecognized)\b|\bnot[ _-]+(?:supported|allowed)\b)/i;

const asErrorLike = (value: unknown): ErrorLike | undefined =>
  value != null && typeof value === 'object' && !Array.isArray(value)
    ? (value as ErrorLike)
    : undefined;

const getStatus = (error: ErrorLike): number | undefined => {
  const value = error.response?.status ?? error.status ?? error.statusCode;
  const status = Number(value);
  return Number.isInteger(status) ? status : undefined;
};

const getErrorCandidates = (error: ErrorLike): ErrorLike[] => {
  const responseData = asErrorLike(error.response?.data);
  return [
    error,
    asErrorLike(error.error),
    asErrorLike(error.cause),
    responseData,
    asErrorLike(responseData?.error),
  ].filter((value): value is ErrorLike => value != null);
};

const hasTransportSignal = (candidate: ErrorLike): boolean => {
  const code = typeof candidate.code === 'string' ? candidate.code.toLowerCase() : undefined;
  const name = typeof candidate.name === 'string' ? candidate.name.toLowerCase() : undefined;
  const stringError = typeof candidate.error === 'string' ? candidate.error : undefined;
  const stringCause = typeof candidate.cause === 'string' ? candidate.cause : undefined;

  return (
    (code != null && TRANSPORT_CODES.has(code)) ||
    (name != null && TRANSPORT_NAMES.has(name)) ||
    (typeof candidate.message === 'string' && TRANSPORT_MESSAGE.test(candidate.message)) ||
    (stringError != null && TRANSPORT_MESSAGE.test(stringError)) ||
    (stringCause != null && TRANSPORT_MESSAGE.test(stringCause))
  );
};

const hasExplicitFileRejection = (error: ErrorLike, candidates: ErrorLike[]): boolean => {
  const messages: string[] = [];
  let structuredMatch = false;

  for (const candidate of candidates) {
    const code = typeof candidate.code === 'string' ? candidate.code.toLowerCase() : undefined;
    const stringError = typeof candidate.error === 'string' ? candidate.error : undefined;
    if (hasTransportSignal(candidate)) {
      return false;
    }
    if (code != null && ELIGIBLE_CODES.has(code)) {
      structuredMatch = true;
    }
    if (typeof candidate.message === 'string') {
      messages.push(candidate.message);
    }
    if (stringError != null) {
      messages.push(stringError);
    }
  }

  if (typeof error.response?.data === 'string') {
    if (TRANSPORT_MESSAGE.test(error.response.data)) {
      return false;
    }
    messages.push(error.response.data);
  }

  return (
    structuredMatch ||
    messages.some((message) => FILE_REFERENCE.test(message) && REJECTION.test(message))
  );
};

const getFallbackFilenames = (attachments: IMongoFile[]): string[] => {
  const filenames: string[] = [];
  for (const file of attachments) {
    if (
      file.type === 'application/pdf' &&
      file.source !== FileSources.text &&
      !!file.text?.trim()
    ) {
      filenames.push(file.filename);
    }
  }
  return filenames;
};

export class FileInputUnsupportedError extends Error {
  readonly code: ErrorTypes.FILE_INPUT_UNSUPPORTED = ErrorTypes.FILE_INPUT_UNSUPPORTED;
  readonly status: number;
  readonly filenames: string[];

  constructor(status: number, filenames: string[]) {
    super(JSON.stringify({ code: ErrorTypes.FILE_INPUT_UNSUPPORTED, status, filenames }));
    this.name = 'FileInputUnsupportedError';
    this.status = status;
    this.filenames = [...filenames];
  }
}

export const normalizeFileInputUnsupportedError = ({
  error,
  attachments = [],
  assistantOutputSeen,
  fileInputMode,
}: NormalizeParams): FileInputUnsupportedError | null => {
  if (assistantOutputSeen || fileInputMode === FileInputMode.TEXT_FALLBACK) {
    return null;
  }

  const candidate = asErrorLike(error);
  if (!candidate) {
    return null;
  }

  const status = getStatus(candidate);
  if (status == null || !ELIGIBLE_STATUSES.has(status)) {
    return null;
  }

  const filenames = getFallbackFilenames(attachments);
  if (filenames.length === 0) {
    return null;
  }

  const errorCandidates = getErrorCandidates(candidate);
  if (!hasExplicitFileRejection(candidate, errorCandidates)) {
    return null;
  }

  return new FileInputUnsupportedError(status, filenames);
};
