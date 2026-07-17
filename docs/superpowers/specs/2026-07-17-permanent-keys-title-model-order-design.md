# Permanent User Keys, Chinese Titles, Native Search, Reasoning Summaries, and Model Ordering

## Goal

Customize the deployed LibreChat instance so that:

- every provider key is stored per authenticated user without an expiration time;
- generated conversation titles describe the conversation in Simplified Chinese;
- normal OpenAI text conversations can search the web automatically with the provider's native Responses API tool;
- normal OpenAI text conversations request and display an official reasoning summary when the provider supplies one;
- the `GPT Image 2` model specification appears after the normal OpenAI text models;
- future LibreChat upgrades can preserve these changes with a predictable rollback path.

## Current State and Root Causes

LibreChat already stores provider keys by authenticated `userId`, encrypts their values, and treats a missing `expiresAt` field as permanent. The client currently defaults the expiration selector to 12 hours and sends the selected timestamp to the server. The server accepts that timestamp, so hiding the selector alone would not enforce the deployment policy.

The current Chinese title prompt does not contain the `{convo}` template variable. With `titleMethod: completion`, the title chain therefore sends only the instruction to the model and omits the conversation. Recent database records confirm that the resulting titles paraphrase the instruction instead of describing the user message.

The OpenAI endpoint submenu renders endpoint-grouped model specifications before the endpoint's ordinary models. Because `GPT Image 2` is grouped under `openAI`, it is displayed first.

An API model does not inherit the tools available in the ChatGPT product. LibreChat currently sends the four OpenAI text models without `web_search`, so the models correctly report that they cannot access live information. A production compatibility probe against the configured sub2api endpoint returned HTTP 200, executed a `web_search_call`, and emitted Responses API annotations when sent `tools: [{ type: "web_search" }]`. The existing sub2api account can therefore provide native search without Tavily, Serper, or another search-provider key.

OpenAI reasoning models do not expose their private chain of thought. The Responses API can instead return a model-generated reasoning summary when `reasoning.summary` is requested. LibreChat already models `reasoning_summary` values (`auto`, `concise`, and `detailed`) and renders structured reasoning content, while the inspected sub2api implementation forwards the corresponding Responses API summary events. The deployment does not currently request a summary by default, so users normally see only the final answer.

## Design

### Permanent Per-User Keys

Remove the expiration selector and all expiration-choice state from `SetKeyDialog`. Saving a key will submit it as non-expiring, while the existing key status continues to report that the saved key never expires.

The `PUT /api/keys` route will enforce the deployment policy by passing `expiresAt: null` to `updateUserKey`, regardless of any `expiresAt` supplied by a client. The data-schema method already translates `null` into an `$unset` for `expiresAt`, including when an existing temporary key is replaced. Authentication remains the source of `userId`; no user document is mutated, so auth user document cache invalidation is not required.

The current production database contains two provider-key records for the administrator and neither has `expiresAt`. No data migration is needed, but the deployment verification will check that no expiring key records remain.

### Chinese Conversation Titles

Configure title generation globally with:

```yaml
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
```

The explicit text title model prevents the image Agent from attempting title generation with `gpt-image-2`. Title generation uses the requesting user's saved OpenAI credentials, preserving per-user billing and access isolation.

Existing conversation titles will not be rewritten automatically. Verification will create a new conversation and confirm its generated title is a Chinese summary of the actual message rather than a copy of the title instruction.

### Automatic Native Web Search and Reasoning Summaries

Add optional `defaultWebSearch` and `defaultReasoningSummary` fields to the built-in OpenAI endpoint configuration. The production configuration will set:

```yaml
endpoints:
  openAI:
    defaultWebSearch: true
    defaultReasoningSummary: "auto"
```

When a direct OpenAI conversation does not explicitly define `web_search`, endpoint initialization will use this deployment default. Both the resolved provider and the public request endpoint must be `openAI`; this prevents the default from leaking into OpenAI-backed Agents. LibreChat already converts `web_search: true` into `useResponsesApi: true` and binds the provider-native `{ type: "web_search" }` tool. The model decides whether a question needs a search, so ordinary prompts do not necessarily incur a search call. A user can explicitly disable the parameter for a conversation from the existing parameters panel.

When a normal OpenAI conversation does not explicitly define `reasoning_summary`, endpoint initialization will use `defaultReasoningSummary: "auto"`. A non-empty effective summary also enables `useResponsesApi` when the conversation has not explicitly selected an API mode, so disabling web search does not silently disable the summary. LibreChat then sends the Responses API reasoning summary request and displays any returned summary as collapsible reasoning content. The OpenAI conversation parser will preserve the explicit empty `ReasoningSummary.none` sentinel instead of cleaning it with other empty strings, so a user can disable the summary and remain distinct from a conversation that has no value. This is an official model-generated summary, not the model's private chain of thought; models or provider routes that return no summary continue to show the final answer normally.

Title generation will explicitly request `web_search: false` and `reasoning_summary: ""` before it initializes the configured `openAI / gpt-5.5` title model. This keeps titles on the non-search, non-summary path and prevents unrelated tool calls or reasoning output for every new conversation. The image model uses the Agents endpoint and is not affected by either OpenAI conversation default.

This design keeps the existing four model names and does not create duplicate "online" model entries. It also keeps provider credentials per user: the Responses request uses the same saved OpenAI-compatible key as the corresponding chat.

### Image Model Ordering

Within an endpoint submenu, render the endpoint's ordinary models before its endpoint-grouped model specifications. The existing OpenAI grouping remains intact, so users still find `GPT Image 2` inside OpenAI without an additional nested group. With the current configuration, this places the four text models first and `GPT Image 2` last.

This ordering rule applies consistently to any future model specification grouped under an endpoint. Global search behavior is unchanged.

## Testing

- Add a keys route test proving that a client-supplied expiration is ignored and `expiresAt: null` reaches the database method.
- Add or extend model selector tests proving ordinary endpoint models render before grouped model specifications.
- Add configuration-schema coverage for `endpoints.openAI.defaultWebSearch` and `endpoints.openAI.defaultReasoningSummary`, including rejection of an invalid summary mode.
- Add conversation-schema coverage proving an explicit empty reasoning-summary sentinel survives request parsing while an absent value remains absent.
- Add OpenAI initialization coverage proving the deployment defaults enable native search and `auto` reasoning summaries only for direct OpenAI conversations with no explicit values, that a summary remains on Responses API when search is disabled, that explicit disable values remain authoritative, and that OpenAI-backed Agents do not inherit the defaults.
- Add title-generation coverage proving title provider initialization always receives `web_search: false` and `reasoning_summary: ""`.
- Run focused API and client tests, formatting checks for changed files, and the production client build.
- Validate `librechat.yaml` with the project's configuration schema.
- After deployment, verify HTTPS, container health, recent API logs, permanent key records, a newly generated Chinese title, the visible OpenAI model order, a current-information query that visibly performs web search, and a reasoning task that displays a collapsible summary when the selected provider model returns one.

## Deployment and Rollback

Build a custom LibreChat image from this repository and assign an immutable tag containing the upstream version and customization revision, for example `librechat-custom:v0.8.7-1`. The lightweight overlay contains the compiled client, the compiled `packages/api` and `packages/data-provider` outputs, the keys route, and the title controller. Update `compose.cloud.yml` to use that exact tag. Do not deploy the customized API with `latest`.

Before changing the running service, back up `compose.cloud.yml`, `librechat.yaml`, and the relevant MongoDB data. Keep the previously deployed image tag locally. Rollback consists of restoring the previous Compose image tag and recreating only the API service; database schema changes are not required by this customization.

## Upgrade Strategy

Keep the customization as small, focused Git commits on a dedicated branch. For each LibreChat upgrade:

1. Fetch the desired upstream release tag and create an upgrade branch.
2. Rebase or cherry-pick the customization commits onto that release, resolving only genuine upstream conflicts.
3. Run the focused tests, full client build, and configuration validation before deployment.
4. Build a new immutable image tag such as `librechat-custom:v0.8.8-1`.
5. Deploy the new tag, run smoke tests, and retain the previous tag until the new version has been stable.

The repository should be backed by a private Git remote so the customization and upgrade history are not stored only on the workstation or server.
