# Permanent Keys, Chinese Titles, and Model Ordering Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deploy a maintainable LibreChat customization that forces permanent per-user provider keys, generates accurate Simplified Chinese conversation titles, and lists `GPT Image 2` after the OpenAI text models.

**Architecture:** Enforce permanent keys at both the React dialog and authenticated keys API. Keep title behavior in the deployment configuration, and change only the endpoint submenu ordering in the client. Build the frontend on the workstation, then create a small server-side overlay image from the pinned official LibreChat image so the production server does not perform a memory-intensive application build.

**Tech Stack:** React 18, TypeScript, Express, Jest, Docker/Compose, MongoDB, YAML, PowerShell, SSH.

---

## File Map

- Modify `api/server/routes/keys.js`: force every user-key update to clear `expiresAt`.
- Modify `api/server/routes/__tests__/keys.spec.js`: prove client-supplied expiration is ignored.
- Modify `client/src/components/Input/SetKeyDialog/SetKeyDialog.tsx`: remove the expiration selector and always request permanent storage.
- Create `client/src/components/Input/SetKeyDialog/__tests__/SetKeyDialog.spec.tsx`: verify the selector is absent and submission uses `null` expiration.
- Modify `client/src/components/Chat/Menus/Endpoints/components/EndpointItem.tsx`: render normal endpoint models before grouped model specs.
- Modify `client/src/components/Chat/Menus/Endpoints/components/__tests__/EndpointItem.test.tsx`: verify text models precede the image spec.
- Create `deploy/librechat-custom/Containerfile`: overlay compiled client assets and the keys route onto a pinned official image.
- Create `deploy/librechat-custom/config.yaml`: version the production title and model-spec configuration.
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

### Task 4: Put the Image Spec After Text Models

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

### Task 5: Add Versioned Deployment Inputs

**Files:**
- Create: `deploy/librechat-custom/Containerfile`
- Create: `deploy/librechat-custom/config.yaml`
- Create: `deploy/librechat-custom/compose.cloud.yml`

- [ ] **Step 1: Create the lightweight overlay Containerfile**

```dockerfile
ARG BASE_IMAGE=registry.librechat.ai/danny-avila/librechat@sha256:c5db3331b845e1f289f8d04c0c77936c4bbe372f76730a804abc1c37e44d23a9
FROM ${BASE_IMAGE}

COPY --chown=node:node client-dist/ /app/client/dist/
COPY --chown=node:node keys.js /app/api/server/routes/keys.js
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
node -e "const fs=require('fs');const yaml=require('js-yaml');const {configSchema}=require('librechat-data-provider');const value=yaml.load(fs.readFileSync('deploy/librechat-custom/config.yaml','utf8'));const result=configSchema.safeParse(value);if(!result.success){console.error(result.error);process.exit(1)}"
git diff --check
```

Expected: both commands exit `0`.

- [ ] **Step 5: Commit deployment inputs**

```powershell
git add deploy/librechat-custom/Containerfile deploy/librechat-custom/config.yaml deploy/librechat-custom/compose.cloud.yml
git commit -m "build: add versioned LibreChat overlay deployment"
```

### Task 6: Run Full Local Verification and Build

- [ ] **Step 1: Run all focused tests together**

```powershell
Set-Location api
npx jest server/routes/__tests__/keys.spec.js --runInBand --coverage=false
Set-Location ..\client
npx jest src/components/Input/SetKeyDialog/__tests__/SetKeyDialog.spec.tsx src/components/Chat/Menus/Endpoints/components/__tests__/EndpointItem.test.tsx --runInBand --coverage=false
Set-Location ..
```

Expected: all focused suites PASS with no test errors.

- [ ] **Step 2: Run formatting and lint checks for changed source files**

```powershell
npx prettier --check api/server/routes/keys.js api/server/routes/__tests__/keys.spec.js client/src/components/Input/SetKeyDialog/SetKeyDialog.tsx client/src/components/Input/SetKeyDialog/__tests__/SetKeyDialog.spec.tsx client/src/components/Chat/Menus/Endpoints/components/EndpointItem.tsx client/src/components/Chat/Menus/Endpoints/components/__tests__/EndpointItem.test.tsx
npx eslint api/server/routes/keys.js api/server/routes/__tests__/keys.spec.js client/src/components/Input/SetKeyDialog/SetKeyDialog.tsx client/src/components/Input/SetKeyDialog/__tests__/SetKeyDialog.spec.tsx client/src/components/Chat/Menus/Endpoints/components/EndpointItem.tsx client/src/components/Chat/Menus/Endpoints/components/__tests__/EndpointItem.test.tsx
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
git status --short
```

Expected: `True`; only known ignored build output and the unrelated `.codex-chinese-titles.yaml` remain outside committed changes.

### Task 7: Back Up and Build the Overlay Image on the Server

- [ ] **Step 1: Package and upload only the required build inputs**

```powershell
tar -czf .codex-librechat-client-dist.tgz -C client/dist .
ssh -i "$env:USERPROFILE\.ssh\google_compute_engine" wwwlu@136.110.120.0 "sudo rm -rf /opt/librechat/custom-build-v0.8.7-1 && sudo mkdir -p /opt/librechat/custom-build-v0.8.7-1/client-dist && sudo chown -R wwwlu:wwwlu /opt/librechat/custom-build-v0.8.7-1"
scp -i "$env:USERPROFILE\.ssh\google_compute_engine" .codex-librechat-client-dist.tgz api/server/routes/keys.js deploy/librechat-custom/Containerfile wwwlu@136.110.120.0:/opt/librechat/custom-build-v0.8.7-1/
ssh -i "$env:USERPROFILE\.ssh\google_compute_engine" wwwlu@136.110.120.0 "cd /opt/librechat/custom-build-v0.8.7-1 && tar -xzf .codex-librechat-client-dist.tgz -C client-dist"
```

Expected: upload and extraction exit `0`.

- [ ] **Step 2: Create a timestamped production backup**

```powershell
ssh -i "$env:USERPROFILE\.ssh\google_compute_engine" wwwlu@136.110.120.0 'set -eu; stamp=$(date +%Y%m%d-%H%M%S); dir=/opt/librechat/backups/$stamp-permanent-keys; sudo mkdir -p "$dir"; sudo cp /opt/librechat/compose.cloud.yml /opt/librechat/librechat.yaml "$dir"/; sudo sh -c "docker exec chat-mongodb mongodump --db LibreChat --archive --gzip > $dir/LibreChat.archive.gz"; echo "$dir"'
```

Expected: command prints the backup directory and its archive is non-empty.

- [ ] **Step 3: Build the small overlay image**

```powershell
ssh -i "$env:USERPROFILE\.ssh\google_compute_engine" wwwlu@136.110.120.0 "cd /opt/librechat/custom-build-v0.8.7-1 && sudo docker build -f Containerfile -t librechat-custom:v0.8.7-1 ."
```

Expected: exit `0`; Docker reuses the existing pinned base image and adds only the client and route layers.

- [ ] **Step 4: Inspect the image before deployment**

```powershell
ssh -i "$env:USERPROFILE\.ssh\google_compute_engine" wwwlu@136.110.120.0 "sudo docker image inspect librechat-custom:v0.8.7-1 --format '{{.Id}} {{.RepoTags}}'; sudo docker run --rm librechat-custom:v0.8.7-1 grep -n 'expiresAt: null' /app/api/server/routes/keys.js"
```

Expected: image ID and tag are printed; `keys.js` contains the permanent-expiration enforcement.

### Task 8: Validate Configuration and Deploy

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
ssh -i "$env:USERPROFILE\.ssh\google_compute_engine" wwwlu@136.110.120.0 'set -eu; backup=$(ls -dt /opt/librechat/backups/*-permanent-keys | head -n 1); sudo cp "$backup/librechat.yaml" /opt/librechat/librechat.yaml; sudo cp "$backup/compose.cloud.yml" /opt/librechat/compose.cloud.yml; cd /opt/librechat; sudo docker compose -f docker-compose.yml -f compose.cloud.yml up -d --no-deps --force-recreate api'
```

Expected: Compose restores the official image configuration and recreates only the API service. The MongoDB archive remains available but does not need restoration because this customization has no schema migration.

### Task 9: Production Verification and Cleanup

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
- a new Chinese test message receives a meaningful Chinese conversation title that is not the title instruction.

- [ ] **Step 5: Remove temporary transfer artifacts**

```powershell
Remove-Item -LiteralPath .codex-librechat-client-dist.tgz -Force
if (Test-Path .codex-chinese-titles.yaml) { Remove-Item -LiteralPath .codex-chinese-titles.yaml -Force }
ssh -i "$env:USERPROFILE\.ssh\google_compute_engine" wwwlu@136.110.120.0 "sudo rm -f /tmp/librechat.yaml.new /tmp/compose.cloud.yml.new /tmp/librechat.yaml.chinese-titles"
git status --short
```

Expected: temporary files are absent and the tracked worktree is clean.

### Task 10: Document the Upgrade Command Sequence

- [ ] **Step 1: Record the immutable image and base digest**

Add the deployed image tag, base digest, backup directory, and smoke-test result to the deployment handoff notes in the final response. The next upgrade must use the matching upstream source version and a new image tag such as `librechat-custom:v0.8.8-1`; never overwrite `v0.8.7-1`.

- [ ] **Step 2: Preserve the customization commits on the private origin**

After user approval to publish repository changes, push the customization branch to `origin`. Do not force-push. The server deployment does not depend on this push, but the private remote is the durable source for future upgrades.
