const assert = require('node:assert/strict');
const path = require('node:path');

const converterPath =
  process.argv[2] ??
  path.join(
    process.cwd(),
    'node_modules',
    '@langchain',
    'openai',
    'dist',
    'converters',
    'responses.cjs',
  );
const { convertResponsesMessageToAIMessage } = require(converterPath);

const message = convertResponsesMessageToAIMessage({
  id: 'resp_compatibility_test',
  object: 'response',
  created_at: 0,
  model: 'gpt-compatibility-test',
  status: 'completed',
  output: [
    {
      id: 'msg_compatibility_test',
      type: 'message',
      role: 'assistant',
      status: 'completed',
      content: [{ type: 'output_text', text: 'ok' }],
    },
  ],
});

assert.equal(message.content[0].text, 'ok');
assert.deepEqual(message.content[0].annotations, []);
console.log('responses annotations compatibility verified');
