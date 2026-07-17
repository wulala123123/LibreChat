const fs = require('node:fs');
const path = require('node:path');

const convertersDirectory =
  process.argv[2] ?? '/app/node_modules/@langchain/openai/dist/converters';
const original = 'annotations: part.annotations.map(convertOpenAIAnnotationToLangChain),';
const replacement =
  'annotations: (part.annotations ?? []).map(convertOpenAIAnnotationToLangChain),';

for (const filename of ['responses.cjs', 'responses.js']) {
  const filepath = path.join(convertersDirectory, filename);
  const source = fs.readFileSync(filepath, 'utf8');

  if (source.includes(replacement)) {
    continue;
  }
  if (!source.includes(original)) {
    throw new Error(`Unsupported @langchain/openai converter: ${filepath}`);
  }

  fs.writeFileSync(filepath, source.replace(original, replacement));
}
