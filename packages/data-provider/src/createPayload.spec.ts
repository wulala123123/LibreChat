import type { TSubmission } from './types';
import createPayload from './createPayload';
import { EModelEndpoint } from './schemas';
import { FileInputMode } from './config';

it.each([true, false])('copies PDF fallback flags into the request payload (%s)', (attempted) => {
  const submission = {
    userMessage: {
      conversationId: 'conversation-1',
      parentMessageId: 'root',
      messageId: 'user-1',
      isCreatedByUser: true,
      text: 'summarize',
      files: [{ file_id: 'pdf-1' }],
    },
    messages: [],
    isTemporary: false,
    conversation: { conversationId: 'conversation-1', endpoint: EModelEndpoint.agents },
    endpointOption: { endpoint: EModelEndpoint.agents },
    fileInputMode: FileInputMode.TEXT_FALLBACK,
    fileFallbackAttempted: attempted,
  } as TSubmission;

  expect(createPayload(submission).payload).toEqual(
    expect.objectContaining({
      fileInputMode: 'text_fallback',
      fileFallbackAttempted: attempted,
    }),
  );
});
