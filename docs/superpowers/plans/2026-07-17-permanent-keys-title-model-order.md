# Permanent Keys, Chinese Titles, Native Search, Reasoning Summaries, and Model Ordering Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deploy a maintainable LibreChat customization that forces permanent per-user provider keys, generates accurate Simplified Chinese conversation titles, enables native web search and official reasoning summaries by default for OpenAI text conversations, and lists `GPT Image 2` after the text models.

**Architecture:** Enforce permanent keys at both the React dialog and authenticated keys API. Add typed built-in OpenAI deployment defaults that are applied only when a conversation does not explicitly set search or reasoning-summary options, and explicitly disable both defaults for title generation. Keep the Chinese title prompt and image Agent mapping in versioned YAML, build all changed packages on the workstation, then create a small server-side overlay image from the pinned official LibreChat image so production does not perform a memory-intensive application build.

**Tech Stack:** React 18, TypeScript, Express, Jest, Docker/Compose, MongoDB, YAML, PowerShell, SSH.

---

## File Map

- Modify `api/server/routes/keys.js`: force every user-key update to clear `expiresAt`.
- Modify `api/server/routes/__tests__/keys.spec.js`: prove client-supplied expiration is ignored.
- Modify `client/src/components/Input/SetKeyDialog/SetKeyDialog.tsx`: remove the expiration selector and always request permanent storage.
- Create `client/src/components/Input/SetKeyDialog/__tests__/SetKeyDialog.spec.tsx`: verify the selector is absent and submission uses `null` expiration.
- Modify `packages/data-provider/src/config.ts`: add typed OpenAI defaults for native web search and reasoning summaries.
- Modify `packages/data-provider/src/config.spec.ts`: validate both OpenAI default fields and reject invalid summary modes.
- Modify `packages/data-provider/src/schemas.ts`: preserve the explicit empty reasoning-summary sentinel through conversation parsing.
- Modify `packages/data-provider/src/schemas.spec.ts`: prove an explicit summary opt-out survives parsing while an absent value stays absent.
- Modify `packages/api/src/endpoints/openai/initialize.ts`: apply deployment defaults only when conversation parameters are undefined.
- Modify `packages/api/src/endpoints/openai/initialize.spec.ts`: prove defaults and explicit user disable values have the correct precedence.
- Modify `api/server/controllers/agents/client.js`: disable web search and reasoning summaries for title generation.
- Modify `api/server/controllers/agents/client.test.js`: verify title provider initialization receives both explicit disable values.
- Modify `client/src/components/Chat/Menus/Endpoints/components/EndpointItem.tsx`: render normal endpoint models before grouped model specs.
- Modify `client/src/components/Chat/Menus/Endpoints/components/__tests__/EndpointItem.test.tsx`: verify text models precede the image spec.
- Create `deploy/librechat-custom/Containerfile`: overlay compiled client/package assets and the two changed API controllers onto a pinned official image.
- Create `deploy/librechat-custom/config.yaml`: version the production title, OpenAI defaults, and model-spec configuration.
- Create `deploy/librechat-custom/compose.cloud.yml`: version the production API image override.

### Task 1: Install Exact Dependencies

- [ ] **Step 1: Install from the lockfile**

Run from the repository root:

```powershell
npm ci --no-audit
```

Expected: exit code `0`; `package-lock.json` remains unchanged.

- [ ] **Step 2: Verify the worktree did not gain dependency metadata changes**

```powershell
git status --short
git diff -- package.json package-lock.json
```

Expected: no diff for either package file. Preserve the unrelated untracked `.codex-chinese-titles.yaml` until deployment cleanup.

### Task 2: Enforce Permanent Keys in the API

**Files:**
- Modify: `api/server/routes/__tests__/keys.spec.js`
- Modify: `api/server/routes/keys.js`

- [ ] **Step 1: Change the route test to require a permanent key**

Replace the first `PUT /` test with:

```js
it('should force a user key to be permanent for the authenticated user', async () => {
  updateUserKey.mockResolvedValue({});

  const response = await request(app)
    .put('/api/keys')
    .send({ name: 'openAI', value: 'sk-test-key-123', expiresAt: '2026-12-31' });

  expect(response.status).toBe(201);
  expect(updateUserKey).toHaveBeenCalledWith({
    userId: 'test-user-123',
    name: 'openAI',
    value: 'sk-test-key-123',
    expiresAt: null,
  });
  expect(updateUserKey).toHaveBeenCalledTimes(1);
});
```

Update the other `PUT /` expectations in the same file so their expected `expiresAt` is also `null`.

- [ ] **Step 2: Run the focused test and verify RED**

```powershell
Set-Location api
npx jest server/routes/__tests__/keys.spec.js --runInBand --coverage=false
Set-Location ..
```

Expected: FAIL because `updateUserKey` receives the request's expiration or `undefined` instead of `null`.

- [ ] **Step 3: Implement server-side enforcement**

Change the `PUT /` handler to:

```js
router.put('/', requireJwtAuth, async (req, res) => {
  if (req.body == null || typeof req.body !== 'object') {
    return res.status(400).send({ error: 'Invalid request body.' });
  }
  const { name, value } = req.body;
  await updateUserKey({ userId: req.user.id, name, value, expiresAt: null });
  res.status(201).send();
});
```

This route mutates key documents, not user documents, so the auth user document cache does not need invalidation.

- [ ] **Step 4: Run the focused test and verify GREEN**

```powershell
Set-Location api
npx jest server/routes/__tests__/keys.spec.js --runInBand --coverage=false
Set-Location ..
```

Expected: all tests in `keys.spec.js` PASS.

- [ ] **Step 5: Commit the API enforcement**

```powershell
git add api/server/routes/keys.js api/server/routes/__tests__/keys.spec.js
git commit -m "feat: enforce permanent user provider keys"
```

### Task 3: Remove the Expiration Selector

**Files:**
- Create: `client/src/components/Input/SetKeyDialog/__tests__/SetKeyDialog.spec.tsx`
- Modify: `client/src/components/Input/SetKeyDialog/SetKeyDialog.tsx`

- [ ] **Step 1: Add a failing dialog behavior test**

Create `SetKeyDialog.spec.tsx` with:

```tsx
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import type { ButtonHTMLAttributes, InputHTMLAttributes, PropsWithChildren } from 'react';
import SetKeyDialog from '../SetKeyDialog';

const mockSaveUserKey = jest.fn();

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
  useUserKey: () => ({
    getExpiry: () => 'never',
    saveUserKey: mockSaveUserKey,
  }),
}));

jest.mock('librechat-data-provider/react-query', () => ({
  useRevokeUserKeyMutation: () => ({ mutate: jest.fn(), isLoading: false }),
  useRevokeAllUserKeysMutation: () => ({ mutate: jest.fn(), isLoading: false }),
}));

jest.mock('@librechat/client', () => {
  const Pass = ({ children }: PropsWithChildren) => <>{children}</>;
  const Input = (props: InputHTMLAttributes<HTMLInputElement>) => <input {...props} />;

  return {
    Button: ({ children, onClick, disabled }: ButtonHTMLAttributes<HTMLButtonElement>) => (
      <button type="button" onClick={onClick} disabled={disabled}>
        {children}
      </button>
    ),
    Dropdown: ({ label }: { label: string }) => <div>{label}</div>,
    Input,
    Label: ({ children, htmlFor }: PropsWithChildren<{ htmlFor?: string }>) => (
      <label htmlFor={htmlFor}>{children}</label>
    ),
    OGDialog: Pass,
    OGDialogContent: Pass,
    OGDialogFooter: Pass,
    OGDialogHeader: Pass,
    OGDialogTitle: Pass,
    OGDialogTrigger: Pass,
    SecretInput: Input,
    Spinner: () => null,
    useToastContext: () => ({ showToast: jest.fn() }),
  };
});

jest.mock('../HelpText', () => () => null);

describe('SetKeyDialog', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('hides expiration controls and saves a permanent key', () => {
    render(
      <SetKeyDialog
        open={true}
        onOpenChange={jest.fn()}
        endpoint="anthropic"
      />,
    );

    expect(screen.queryByText('Expires ')).not.toBeInTheDocument();

    fireEvent.change(screen.getByTestId('input-anthropic'), {
      target: { value: 'sk-user-key' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_submit' }));

    expect(mockSaveUserKey).toHaveBeenCalledWith('sk-user-key', null);
  });
});
```

- [ ] **Step 2: Run the focused client test and verify RED**

```powershell
Set-Location client
npx jest src/components/Input/SetKeyDialog/__tests__/SetKeyDialog.spec.tsx --runInBand --coverage=false
Set-Location ..
```

Expected: FAIL because `Expires ` is rendered and `saveUserKey` receives a timestamp.

- [ ] **Step 3: Remove expiration UI and state**

In `SetKeyDialog.tsx`:

- remove `Dropdown` from the `@librechat/client` import;
- delete the `EXPIRY` constant;
- delete `expiresAtLabel`, `expirationOptions`, and `handleExpirationChange`;
- delete the expiration calculation at the start of `submit`;
- call `saveUserKey(key, null)` inside `saveKey`;
- remove the `<Dropdown ... />` block.

The remaining status message continues to show `com_endpoint_config_key_never_expires` for a saved permanent key.

- [ ] **Step 4: Run the focused client test and verify GREEN**

```powershell
Set-Location client
npx jest src/components/Input/SetKeyDialog/__tests__/SetKeyDialog.spec.tsx --runInBand --coverage=false
Set-Location ..
```

Expected: PASS.

- [ ] **Step 5: Commit the dialog change**

```powershell
git add client/src/components/Input/SetKeyDialog/SetKeyDialog.tsx client/src/components/Input/SetKeyDialog/__tests__/SetKeyDialog.spec.tsx
git commit -m "feat: remove provider key expiration controls"
```

### Task 4: Add OpenAI Native Feature Defaults

**Files:**
- Modify: `packages/data-provider/src/config.spec.ts`
- Modify: `packages/data-provider/src/config.ts`
- Modify: `packages/data-provider/src/schemas.spec.ts`
- Modify: `packages/data-provider/src/schemas.ts`
- Modify: `packages/api/src/endpoints/openai/initialize.spec.ts`
- Modify: `packages/api/src/endpoints/openai/initialize.ts`

- [ ] **Step 1: Add failing configuration and conversation-schema tests**

Add this focused suite to `packages/data-provider/src/config.spec.ts`:

```ts
describe('openAIEndpointSchema', () => {
  it('preserves native feature defaults', () => {
    const result = configSchema.safeParse({
      version: '1.0',
      endpoints: {
        openAI: {
          defaultWebSearch: true,
          defaultReasoningSummary: 'auto',
        },
      },
    });

    expect(result.success).toBe(true);
    if (!result.success) {
      return;
    }
    expect(result.data.endpoints?.openAI).toMatchObject({
      defaultWebSearch: true,
      defaultReasoningSummary: 'auto',
    });
  });

  it('rejects an invalid reasoning summary default', () => {
    const result = configSchema.safeParse({
      version: '1.0',
      endpoints: {
        openAI: { defaultReasoningSummary: 'full-chain-of-thought' },
      },
    });

    expect(result.success).toBe(false);
  });
});
```

Add `ReasoningSummary` and `openAISchema` to the existing import from `./schemas` in `packages/data-provider/src/schemas.spec.ts`, then add:

```ts
describe('openAISchema reasoning summary opt-out', () => {
  it('preserves an explicit empty reasoning summary value', () => {
    const result = openAISchema.parse({
      model: 'gpt-5',
      reasoning_summary: ReasoningSummary.none,
    });

    expect(result).toHaveProperty('reasoning_summary', ReasoningSummary.none);
  });

  it('keeps an absent reasoning summary value absent', () => {
    const result = openAISchema.parse({ model: 'gpt-5' });

    expect(result).not.toHaveProperty('reasoning_summary');
  });
});
```

- [ ] **Step 2: Add failing initialization precedence tests**

Import `ReasoningSummary` in `packages/api/src/endpoints/openai/initialize.spec.ts`:

```ts
import { AuthType, EModelEndpoint, ReasoningSummary } from 'librechat-data-provider';
```

Then add:

```ts
describe('initializeOpenAI - deployment defaults', () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  it('applies native feature defaults when conversation values are undefined', async () => {
    const params = createParams({ OPENAI_API_KEY: 'sk-test' });
    params.req.body.endpoint = EModelEndpoint.openAI;
    params.req.config = {
      endpoints: {
        [EModelEndpoint.openAI]: {
          defaultWebSearch: true,
          defaultReasoningSummary: ReasoningSummary.auto,
        },
      },
    } as unknown as BaseInitializeParams['req']['config'];

    try {
      await initializeOpenAI(params);
    } finally {
      (params as unknown as { _restore: () => void })._restore();
    }

    const options = mockGetOpenAIConfig.mock.calls[0][1] as {
      modelOptions: Record<string, unknown>;
    };
    expect(options.modelOptions).toMatchObject({
      model: 'gpt-4',
      web_search: true,
      reasoning_summary: ReasoningSummary.auto,
      useResponsesApi: true,
    });
  });

  it('keeps explicit conversation disable values authoritative', async () => {
    const params = createParams({ OPENAI_API_KEY: 'sk-test' });
    params.req.body.endpoint = EModelEndpoint.openAI;
    params.model_parameters = {
      model: 'gpt-4',
      web_search: false,
      reasoning_summary: ReasoningSummary.none,
    };
    params.req.config = {
      endpoints: {
        [EModelEndpoint.openAI]: {
          defaultWebSearch: true,
          defaultReasoningSummary: ReasoningSummary.auto,
        },
      },
    } as unknown as BaseInitializeParams['req']['config'];

    try {
      await initializeOpenAI(params);
    } finally {
      (params as unknown as { _restore: () => void })._restore();
    }

    const options = mockGetOpenAIConfig.mock.calls[0][1] as {
      modelOptions: Record<string, unknown>;
    };
    expect(options.modelOptions).toMatchObject({
      web_search: false,
      reasoning_summary: ReasoningSummary.none,
    });
    expect(options.modelOptions).not.toHaveProperty('useResponsesApi');
  });

  it('keeps the default reasoning summary on Responses when search is disabled', async () => {
    const params = createParams({ OPENAI_API_KEY: 'sk-test' });
    params.req.body.endpoint = EModelEndpoint.openAI;
    params.model_parameters = { model: 'gpt-4', web_search: false };
    params.req.config = {
      endpoints: {
        [EModelEndpoint.openAI]: {
          defaultWebSearch: true,
          defaultReasoningSummary: ReasoningSummary.auto,
        },
      },
    } as unknown as BaseInitializeParams['req']['config'];

    try {
      await initializeOpenAI(params);
    } finally {
      (params as unknown as { _restore: () => void })._restore();
    }

    const options = mockGetOpenAIConfig.mock.calls[0][1] as {
      modelOptions: Record<string, unknown>;
    };
    expect(options.modelOptions).toMatchObject({
      web_search: false,
      reasoning_summary: ReasoningSummary.auto,
      useResponsesApi: true,
    });
  });

  it('does not apply text-conversation defaults to an OpenAI-backed Agent', async () => {
    const params = createParams({ OPENAI_API_KEY: 'sk-test' });
    params.req.body.endpoint = EModelEndpoint.agents;
    params.req.config = {
      endpoints: {
        [EModelEndpoint.openAI]: {
          defaultWebSearch: true,
          defaultReasoningSummary: ReasoningSummary.auto,
        },
      },
    } as unknown as BaseInitializeParams['req']['config'];

    try {
      await initializeOpenAI(params);
    } finally {
      (params as unknown as { _restore: () => void })._restore();
    }

    const options = mockGetOpenAIConfig.mock.calls[0][1] as {
      modelOptions: Record<string, unknown>;
    };
    expect(options.modelOptions).not.toHaveProperty('web_search');
    expect(options.modelOptions).not.toHaveProperty('reasoning_summary');
  });
});
```

- [ ] **Step 3: Run the schema and initialization tests and verify RED**

```powershell
Set-Location packages/data-provider
npx jest src/config.spec.ts src/schemas.spec.ts --runInBand --coverage=false
Set-Location ../api
npx jest src/endpoints/openai/initialize.spec.ts --runInBand --coverage=false
Set-Location ../..
```

Expected: the configuration tests fail because the new fields are stripped or accepted without validation, the conversation-schema test fails because the explicit empty sentinel is removed, and the initialization suite fails because defaults are absent from `modelOptions`.

- [ ] **Step 4: Add the typed built-in OpenAI configuration and preserve explicit opt-out**

Add `eReasoningSummarySchema` to the schema imports in `packages/data-provider/src/config.ts`, then define the specialized schema immediately after `baseEndpointSchema`:

```ts
export const openAIEndpointSchema = baseEndpointSchema.extend({
  defaultWebSearch: z.boolean().optional(),
  defaultReasoningSummary: eReasoningSummarySchema.optional(),
});

export type TOpenAIEndpoint = z.infer<typeof openAIEndpointSchema>;
```

In `configSchema`, change only the built-in OpenAI entry:

```ts
[EModelEndpoint.openAI]: openAIEndpointSchema.optional(),
```

In `packages/data-provider/src/schemas.ts`, replace the current `openAISchema` transform with:

```ts
export const openAISchema = openAIBaseSchema
  .transform((obj: Partial<TConversation>) => {
    const parsed = removeNullishValues(obj, true);
    if (obj.reasoning_summary === ReasoningSummary.none) {
      parsed.reasoning_summary = ReasoningSummary.none;
    }
    return parsed;
  })
  .catch(() => ({}));
```

This keeps the explicit empty enum sentinel long enough for the server to distinguish “user chose none” from “no conversation value exists,” while continuing to remove unrelated empty strings.

- [ ] **Step 5: Apply defaults without overriding conversation values**

In `packages/api/src/endpoints/openai/initialize.ts`, replace the `modelOptions` construction with:

```ts
const isDirectOpenAIConversation =
  endpoint === EModelEndpoint.openAI && req.body.endpoint === EModelEndpoint.openAI;
const configuredReasoningSummary =
  model_parameters?.reasoning_summary === undefined
    ? openAIConfig?.defaultReasoningSummary
    : model_parameters.reasoning_summary;

const defaultModelParameters =
  isDirectOpenAIConversation
    ? {
        ...(model_parameters?.web_search === undefined &&
        openAIConfig?.defaultWebSearch !== undefined
          ? { web_search: openAIConfig.defaultWebSearch }
          : {}),
        ...(model_parameters?.reasoning_summary === undefined &&
        openAIConfig?.defaultReasoningSummary !== undefined
          ? { reasoning_summary: openAIConfig.defaultReasoningSummary }
          : {}),
        ...(model_parameters?.useResponsesApi === undefined &&
        typeof configuredReasoningSummary === 'string' &&
        configuredReasoningSummary.length > 0
          ? { useResponsesApi: true }
          : {}),
      }
    : {};

const modelOptions = {
  ...defaultModelParameters,
  ...(model_parameters ?? {}),
  model: modelName,
  user: req.user?.id,
};
```

The request and provider guard prevents an `openAI` deployment default from leaking into Azure initialization or an OpenAI-backed Agent such as `GPT Image 2`. Checking for `undefined` preserves explicit `false` and the empty `ReasoningSummary.none` value. A non-empty effective summary opts into Responses API only when the conversation has not explicitly selected an API mode, so turning off search does not also turn off summaries.

- [ ] **Step 6: Run both focused suites and verify GREEN**

```powershell
Set-Location packages/data-provider
npx jest src/config.spec.ts src/schemas.spec.ts --runInBand --coverage=false
Set-Location ../api
npx jest src/endpoints/openai/initialize.spec.ts --runInBand --coverage=false
Set-Location ../..
```

Expected: both suites PASS.

- [ ] **Step 7: Commit the native feature defaults**

```powershell
git add packages/data-provider/src/config.ts packages/data-provider/src/config.spec.ts packages/data-provider/src/schemas.ts packages/data-provider/src/schemas.spec.ts packages/api/src/endpoints/openai/initialize.ts packages/api/src/endpoints/openai/initialize.spec.ts
git commit -m "feat: add OpenAI native feature defaults"
```

### Task 5: Keep Title Generation Off the Native Feature Path

**Files:**
- Modify: `api/server/controllers/agents/client.test.js`
- Modify: `api/server/controllers/agents/client.js`

- [ ] **Step 1: Add a failing title-initialization test**

Add this import near the top of `client.test.js`:

```js
const { providerConfigMap } = require('@librechat/api');
```

Add the following test to the existing `AgentClient - titleConvo` suite:

```js
it('disables native search and reasoning summaries for title initialization', async () => {
  const originalGetOptions = providerConfigMap[EModelEndpoint.openAI];
  const getOptions = jest.fn(originalGetOptions);
  providerConfigMap[EModelEndpoint.openAI] = getOptions;

  try {
    await client.titleConvo({
      text: 'Test conversation text',
      abortController: new AbortController(),
    });

    expect(getOptions).toHaveBeenCalledWith(
      expect.objectContaining({
        model_parameters: expect.objectContaining({
          model: 'gpt-3.5-turbo',
          web_search: false,
          reasoning_summary: '',
        }),
      }),
    );
  } finally {
    providerConfigMap[EModelEndpoint.openAI] = originalGetOptions;
  }
});
```

- [ ] **Step 2: Run the title suite and verify RED**

```powershell
Set-Location api
npx jest server/controllers/agents/client.test.js --runInBand --coverage=false
Set-Location ..
```

Expected: FAIL because title `model_parameters` contain only `model`.

- [ ] **Step 3: Explicitly disable both defaults for titles**

In `AgentClient.titleConvo`, initialize `clientOptions` as:

```js
let clientOptions = {
  model: agent.model || agent.model_parameters.model,
  web_search: false,
  reasoning_summary: '',
};
```

This explicit state is consumed before the deployment defaults are considered. It does not affect the main conversation run.

- [ ] **Step 4: Run the title suite and verify GREEN**

```powershell
Set-Location api
npx jest server/controllers/agents/client.test.js --runInBand --coverage=false
Set-Location ..
```

Expected: all `AgentClient - titleConvo` tests PASS.

- [ ] **Step 5: Commit title isolation**

```powershell
git add api/server/controllers/agents/client.js api/server/controllers/agents/client.test.js
git commit -m "fix: keep title generation off native features"
```

### Task 6: Put the Image Spec After Text Models

**Files:**
- Modify: `client/src/components/Chat/Menus/Endpoints/components/__tests__/EndpointItem.test.tsx`
- Modify: `client/src/components/Chat/Menus/Endpoints/components/EndpointItem.tsx`

- [ ] **Step 1: Extend the endpoint test fixtures**

Import `TModelSpec`, add mutable `mockModelSpecs`, and return it from the mocked selector context:

```tsx
import type { TModelSpec } from 'librechat-data-provider';

let mockModelSpecs: TModelSpec[] = [];

// In useModelSelectorContext:
modelSpecs: mockModelSpecs,
endpointsConfig: {},
handleSelectModel: jest.fn(),
handleSelectSpec: jest.fn(),
```

Extend the `~/hooks` mock:

```tsx
jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
  useFavorites: () => ({
    isFavoriteModel: () => false,
    toggleFavoriteModel: jest.fn(),
    isFavoriteAgent: () => false,
    toggleFavoriteAgent: jest.fn(),
    isFavoriteSpec: () => false,
    toggleFavoriteSpec: jest.fn(),
  }),
  useIsActiveItem: () => ({ ref: { current: null }, isActive: false }),
}));
```

Reset `mockModelSpecs = []` in `beforeEach`, then add:

```tsx
it('renders endpoint models before grouped model specs', () => {
  const openAIEndpoint: Endpoint = {
    value: 'openAI',
    label: 'OpenAI',
    hasModels: true,
    models: [{ name: 'gpt-5.6-sol' }, { name: 'gpt-5.5' }],
    icon: null,
  };
  mockModelSpecs = [
    {
      name: 'gpt-image-2',
      label: 'GPT Image 2',
      group: 'openAI',
      preset: { endpoint: 'agents', agent_id: 'image-agent' },
    },
  ];

  render(<EndpointItem endpoint={openAIEndpoint} endpointIndex={0} />);

  const textModel = screen.getByText('gpt-5.5');
  const imageModel = screen.getByText('GPT Image 2');
  expect(textModel.compareDocumentPosition(imageModel)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
});
```

- [ ] **Step 2: Run the focused test and verify RED**

```powershell
Set-Location client
npx jest src/components/Chat/Menus/Endpoints/components/__tests__/EndpointItem.test.tsx --runInBand --coverage=false
Set-Location ..
```

Expected: FAIL because `GPT Image 2` currently precedes `gpt-5.5`.

- [ ] **Step 3: Reorder the endpoint submenu**

In `EndpointMenuContent`, render `renderEndpointModels(...)` before:

```tsx
{endpointSpecs.map((spec: TModelSpec) => (
  <ModelSpecItem key={spec.name} spec={spec} isSelected={selectedSpec === spec.name} />
))}
```

Keep marketplace rendering and separator behavior unchanged.

- [ ] **Step 4: Run the focused test and verify GREEN**

```powershell
Set-Location client
npx jest src/components/Chat/Menus/Endpoints/components/__tests__/EndpointItem.test.tsx --runInBand --coverage=false
Set-Location ..
```

Expected: all `EndpointItem` tests PASS.

- [ ] **Step 5: Commit the ordering change**

```powershell
git add client/src/components/Chat/Menus/Endpoints/components/EndpointItem.tsx client/src/components/Chat/Menus/Endpoints/components/__tests__/EndpointItem.test.tsx
git commit -m "fix: list grouped image model after endpoint models"
```

### Task 7: Add Versioned Deployment Inputs

**Files:**
- Create: `deploy/librechat-custom/Containerfile`
- Create: `deploy/librechat-custom/config.yaml`
- Create: `deploy/librechat-custom/compose.cloud.yml`

- [ ] **Step 1: Create the lightweight overlay Containerfile**

```dockerfile
ARG BASE_IMAGE=registry.librechat.ai/danny-avila/librechat@sha256:c5db3331b845e1f289f8d04c0c77936c4bbe372f76730a804abc1c37e44d23a9
FROM ${BASE_IMAGE}

COPY --chown=node:node client-dist/ /app/client/dist/
COPY --chown=node:node data-provider-dist/ /app/packages/data-provider/dist/
COPY --chown=node:node packages-api-dist/ /app/packages/api/dist/
COPY --chown=node:node keys.js /app/api/server/routes/keys.js
COPY --chown=node:node client.js /app/api/server/controllers/agents/client.js
```

- [ ] **Step 2: Create the versioned cloud configuration**

Create `deploy/librechat-custom/config.yaml`:

```yaml
version: 1.3.13
cache: true
endpoints:
  all:
    titleConvo: true
    titleMethod: "completion"
    titleEndpoint: "openAI"
    titleModel: "gpt-5.5"
    titlePrompt: |-
      请根据以下对话生成一个简短、准确的简体中文标题。只输出标题，不要引号、前缀或解释，最多二十个汉字。

      对话：
      {convo}
  openAI:
    defaultWebSearch: true
    defaultReasoningSummary: "auto"
modelSpecs:
  addedEndpoints:
    - "openAI"
  list:
    - name: "gpt-image-2"
      label: "GPT Image 2"
      description: "Generate images in a normal LibreChat conversation"
      group: "openAI"
      groupIcon: "openAI"
      preset:
        endpoint: "agents"
        agent_id: "agent_c8pcwmDuR6xbA1swbPhDY"
```

- [ ] **Step 3: Create the immutable Compose override**

Create `deploy/librechat-custom/compose.cloud.yml`:

```yaml
services:
  api:
    image: librechat-custom:v0.8.7-1
    ports: !override
      - "127.0.0.1:3080:3080"
    volumes:
      - type: bind
        source: ./librechat.yaml
        target: /app/librechat.yaml
    networks:
      - default
      - proxy

  admin-panel:
    ports: !override
      - "127.0.0.1:3000:3000"
    networks:
      - default
      - proxy

networks:
  proxy:
    external: true
```

- [ ] **Step 4: Validate deployment inputs**

```powershell
npm run build:data-provider
node -e "const fs=require('fs');const yaml=require('js-yaml');const {configSchema}=require('librechat-data-provider');const value=yaml.load(fs.readFileSync('deploy/librechat-custom/config.yaml','utf8'));const result=configSchema.safeParse(value);if(!result.success){console.error(result.error);process.exit(1)}"
git diff --check
```

Expected: all commands exit `0`; the parsed configuration retains both OpenAI default fields.

- [ ] **Step 5: Commit deployment inputs**

```powershell
git add deploy/librechat-custom/Containerfile deploy/librechat-custom/config.yaml deploy/librechat-custom/compose.cloud.yml
git commit -m "build: add versioned LibreChat overlay deployment"
```

### Task 8: Run Full Local Verification and Build

- [ ] **Step 1: Run all focused tests together**

```powershell
Set-Location packages/data-provider
npx jest src/config.spec.ts src/schemas.spec.ts --runInBand --coverage=false
Set-Location ../api
npx jest src/endpoints/openai/initialize.spec.ts --runInBand --coverage=false
Set-Location ../../api
npx jest server/routes/__tests__/keys.spec.js --runInBand --coverage=false
npx jest server/controllers/agents/client.test.js --runInBand --coverage=false
Set-Location ..\client
npx jest src/components/Input/SetKeyDialog/__tests__/SetKeyDialog.spec.tsx src/components/Chat/Menus/Endpoints/components/__tests__/EndpointItem.test.tsx --runInBand --coverage=false
Set-Location ..
```

Expected: all focused suites PASS with no test errors.

- [ ] **Step 2: Run formatting and lint checks for changed source files**

```powershell
npx prettier --check api/server/routes/keys.js api/server/routes/__tests__/keys.spec.js api/server/controllers/agents/client.js api/server/controllers/agents/client.test.js packages/data-provider/src/config.ts packages/data-provider/src/config.spec.ts packages/data-provider/src/schemas.ts packages/data-provider/src/schemas.spec.ts packages/api/src/endpoints/openai/initialize.ts packages/api/src/endpoints/openai/initialize.spec.ts client/src/components/Input/SetKeyDialog/SetKeyDialog.tsx client/src/components/Input/SetKeyDialog/__tests__/SetKeyDialog.spec.tsx client/src/components/Chat/Menus/Endpoints/components/EndpointItem.tsx client/src/components/Chat/Menus/Endpoints/components/__tests__/EndpointItem.test.tsx
npx eslint api/server/routes/keys.js api/server/routes/__tests__/keys.spec.js api/server/controllers/agents/client.js api/server/controllers/agents/client.test.js packages/data-provider/src/config.ts packages/data-provider/src/config.spec.ts packages/data-provider/src/schemas.ts packages/data-provider/src/schemas.spec.ts packages/api/src/endpoints/openai/initialize.ts packages/api/src/endpoints/openai/initialize.spec.ts client/src/components/Input/SetKeyDialog/SetKeyDialog.tsx client/src/components/Input/SetKeyDialog/__tests__/SetKeyDialog.spec.tsx client/src/components/Chat/Menus/Endpoints/components/EndpointItem.tsx client/src/components/Chat/Menus/Endpoints/components/__tests__/EndpointItem.test.tsx
```

Expected: exit code `0` from both commands.

- [ ] **Step 3: Build production frontend assets on the workstation**

```powershell
npm run frontend
```

Expected: exit code `0` and `client/dist/index.html` exists.

- [ ] **Step 4: Confirm build artifacts and repository state**

```powershell
Test-Path client/dist/index.html
Test-Path packages/data-provider/dist/index.js
Test-Path packages/api/dist/index.cjs
git status --short
```

Expected: all three `Test-Path` calls return `True`; only known ignored build output and the unrelated `.codex-chinese-titles.yaml` remain outside committed changes.

### Task 9: Back Up and Build the Overlay Image on the Server

- [ ] **Step 1: Package and upload only the required build inputs**

```powershell
tar -czf .codex-librechat-client-dist.tgz -C client/dist .
tar -czf .codex-librechat-data-provider-dist.tgz -C packages/data-provider/dist .
tar -czf .codex-librechat-packages-api-dist.tgz -C packages/api/dist .
ssh -i "$env:USERPROFILE\.ssh\google_compute_engine" wwwlu@136.110.120.0 "sudo rm -rf /opt/librechat/custom-build-v0.8.7-1 && sudo mkdir -p /opt/librechat/custom-build-v0.8.7-1/client-dist /opt/librechat/custom-build-v0.8.7-1/data-provider-dist /opt/librechat/custom-build-v0.8.7-1/packages-api-dist && sudo chown -R wwwlu:wwwlu /opt/librechat/custom-build-v0.8.7-1"
scp -i "$env:USERPROFILE\.ssh\google_compute_engine" .codex-librechat-client-dist.tgz .codex-librechat-data-provider-dist.tgz .codex-librechat-packages-api-dist.tgz api/server/routes/keys.js api/server/controllers/agents/client.js deploy/librechat-custom/Containerfile wwwlu@136.110.120.0:/opt/librechat/custom-build-v0.8.7-1/
ssh -i "$env:USERPROFILE\.ssh\google_compute_engine" wwwlu@136.110.120.0 "cd /opt/librechat/custom-build-v0.8.7-1 && tar -xzf .codex-librechat-client-dist.tgz -C client-dist && tar -xzf .codex-librechat-data-provider-dist.tgz -C data-provider-dist && tar -xzf .codex-librechat-packages-api-dist.tgz -C packages-api-dist"
```

Expected: upload and extraction exit `0`.

- [ ] **Step 2: Create a timestamped production backup**

```powershell
ssh -i "$env:USERPROFILE\.ssh\google_compute_engine" wwwlu@136.110.120.0 'set -eu; stamp=$(date +%Y%m%d-%H%M%S); dir=/opt/librechat/backups/$stamp-librechat-custom; sudo mkdir -p "$dir"; sudo cp /opt/librechat/compose.cloud.yml /opt/librechat/librechat.yaml "$dir"/; sudo sh -c "docker exec chat-mongodb mongodump --db LibreChat --archive --gzip > $dir/LibreChat.archive.gz"; echo "$dir"'
```

Expected: command prints the backup directory and its archive is non-empty.

- [ ] **Step 3: Build the small overlay image**

```powershell
ssh -i "$env:USERPROFILE\.ssh\google_compute_engine" wwwlu@136.110.120.0 "cd /opt/librechat/custom-build-v0.8.7-1 && sudo docker build -f Containerfile -t librechat-custom:v0.8.7-1 ."
```

Expected: exit `0`; Docker reuses the existing pinned base image and adds only the changed compiled assets and controller layers.

- [ ] **Step 4: Inspect the image before deployment**

```powershell
ssh -i "$env:USERPROFILE\.ssh\google_compute_engine" wwwlu@136.110.120.0 "sudo docker image inspect librechat-custom:v0.8.7-1 --format '{{.Id}} {{.RepoTags}}'; sudo docker run --rm librechat-custom:v0.8.7-1 grep -n 'expiresAt: null' /app/api/server/routes/keys.js; sudo docker run --rm librechat-custom:v0.8.7-1 grep -n 'reasoning_summary' /app/api/server/controllers/agents/client.js; sudo docker run --rm librechat-custom:v0.8.7-1 grep -q 'defaultReasoningSummary' /app/packages/data-provider/dist/index.js"
```

Expected: image ID and tag are printed; the route contains permanent-expiration enforcement, the title controller contains its summary opt-out, and the compiled schema contains `defaultReasoningSummary`.

### Task 10: Validate Configuration and Deploy

- [ ] **Step 1: Upload new configuration files without replacing live files**

```powershell
scp -i "$env:USERPROFILE\.ssh\google_compute_engine" deploy/librechat-custom/config.yaml wwwlu@136.110.120.0:/tmp/librechat.yaml.new
scp -i "$env:USERPROFILE\.ssh\google_compute_engine" deploy/librechat-custom/compose.cloud.yml wwwlu@136.110.120.0:/tmp/compose.cloud.yml.new
```

- [ ] **Step 2: Validate the new YAML in the custom image**

```powershell
ssh -i "$env:USERPROFILE\.ssh\google_compute_engine" wwwlu@136.110.120.0 "sudo docker run --rm -v /tmp/librechat.yaml.new:/tmp/librechat.yaml:ro librechat-custom:v0.8.7-1 node -e \"const fs=require('fs');const yaml=require('js-yaml');const {configSchema}=require('librechat-data-provider');const result=configSchema.safeParse(yaml.load(fs.readFileSync('/tmp/librechat.yaml','utf8')));if(!result.success){console.error(result.error);process.exit(1)}\""
```

Expected: exit code `0` with no validation errors.

- [ ] **Step 3: Atomically install config and Compose override**

```powershell
ssh -i "$env:USERPROFILE\.ssh\google_compute_engine" wwwlu@136.110.120.0 "sudo install -o 1001 -g 1002 -m 600 /tmp/librechat.yaml.new /opt/librechat/librechat.yaml && sudo install -o root -g root -m 644 /tmp/compose.cloud.yml.new /opt/librechat/compose.cloud.yml"
```

- [ ] **Step 4: Recreate only the API container**

```powershell
ssh -i "$env:USERPROFILE\.ssh\google_compute_engine" wwwlu@136.110.120.0 "cd /opt/librechat && sudo docker compose -f docker-compose.yml -f compose.cloud.yml up -d --no-deps --force-recreate api"
```

Expected: `LibreChat` is recreated from `librechat-custom:v0.8.7-1`; database and supporting containers remain running.

- [ ] **Step 5: Use the recorded backup for rollback if health checks fail**

Run this only if the recreated API does not become healthy:

```powershell
ssh -i "$env:USERPROFILE\.ssh\google_compute_engine" wwwlu@136.110.120.0 'set -eu; backup=$(ls -dt /opt/librechat/backups/*-librechat-custom | head -n 1); sudo cp "$backup/librechat.yaml" /opt/librechat/librechat.yaml; sudo cp "$backup/compose.cloud.yml" /opt/librechat/compose.cloud.yml; cd /opt/librechat; sudo docker compose -f docker-compose.yml -f compose.cloud.yml up -d --no-deps --force-recreate api'
```

Expected: Compose restores the official image configuration and recreates only the API service. The MongoDB archive remains available but does not need restoration because this customization has no schema migration.

### Task 11: Production Verification and Cleanup

- [ ] **Step 1: Verify container, HTTP, and TLS health**

```powershell
ssh -i "$env:USERPROFILE\.ssh\google_compute_engine" wwwlu@136.110.120.0 "cd /opt/librechat && sudo docker compose -f docker-compose.yml -f compose.cloud.yml ps; curl -fsS -o /dev/null -w '%{http_code}\n' https://llm.webui123.xyz; curl -fsS -o /dev/null https://llm.webui123.xyz"
```

Expected: API is `Up`, HTTP status is `200`, and TLS curl exits `0`.

- [ ] **Step 2: Check startup logs and deployed file metadata**

```powershell
ssh -i "$env:USERPROFILE\.ssh\google_compute_engine" wwwlu@136.110.120.0 "sudo docker logs --since 10m LibreChat 2>&1 | tail -n 300; sudo stat -c '%u:%g %a %n' /opt/librechat/librechat.yaml; sudo docker inspect LibreChat --format '{{.Config.Image}}'"
```

Expected: no startup error, YAML metadata is `1001:1002 600`, and image is `librechat-custom:v0.8.7-1`.

- [ ] **Step 3: Verify all stored provider keys are permanent without reading values**

```powershell
$js='printjson({total:db.keys.countDocuments({}),expiring:db.keys.countDocuments({expiresAt:{$exists:true}})});'
$b64=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($js))
ssh -i "$env:USERPROFILE\.ssh\google_compute_engine" wwwlu@136.110.120.0 "echo $b64 | base64 -d | sudo docker exec -i chat-mongodb mongosh LibreChat --quiet"
```

Expected: `expiring: 0`.

- [ ] **Step 4: Verify visible behavior in the signed-in browser**

Open `https://llm.webui123.xyz` and confirm:

- the Key dialog has no expiration dropdown and reports that the key never expires;
- OpenAI lists `gpt-5.6-sol`, `gpt-5.6-terra`, `gpt-5.6-luna`, `gpt-5.5`, then `GPT Image 2`;
- a new Chinese test message receives a meaningful Chinese conversation title that is not the title instruction;
- asking a current-information question with one of the four text models produces a visible native web-search call and source annotations without configuring Tavily or Serper;
- asking a reasoning-heavy question displays a collapsible reasoning summary when sub2api returns one, while never claiming to expose the model's private chain of thought;
- the image Agent still generates an image and does not inherit either OpenAI text-conversation default.

- [ ] **Step 5: Remove temporary transfer artifacts**

```powershell
Remove-Item -LiteralPath .codex-librechat-client-dist.tgz -Force
Remove-Item -LiteralPath .codex-librechat-data-provider-dist.tgz -Force
Remove-Item -LiteralPath .codex-librechat-packages-api-dist.tgz -Force
if (Test-Path .codex-chinese-titles.yaml) { Remove-Item -LiteralPath .codex-chinese-titles.yaml -Force }
ssh -i "$env:USERPROFILE\.ssh\google_compute_engine" wwwlu@136.110.120.0 "sudo rm -f /tmp/librechat.yaml.new /tmp/compose.cloud.yml.new /tmp/librechat.yaml.chinese-titles"
git status --short
```

Expected: temporary files are absent and the tracked worktree is clean.

### Task 12: Document the Upgrade Command Sequence

- [ ] **Step 1: Record the immutable image and base digest**

Add the deployed image tag, base digest, backup directory, and smoke-test result to the deployment handoff notes in the final response. The next upgrade must use the matching upstream source version and a new image tag such as `librechat-custom:v0.8.8-1`; never overwrite `v0.8.7-1`.

- [ ] **Step 2: Preserve the customization commits on the private origin**

After user approval to publish repository changes, push the customization branch to `origin`. Do not force-push. The server deployment does not depend on this push, but the private remote is the durable source for future upgrades.
