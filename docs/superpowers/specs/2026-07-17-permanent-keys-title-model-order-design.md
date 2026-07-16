# Permanent User Keys, Chinese Titles, and Model Ordering

## Goal

Customize the deployed LibreChat instance so that:

- every provider key is stored per authenticated user without an expiration time;
- generated conversation titles describe the conversation in Simplified Chinese;
- the `GPT Image 2` model specification appears after the normal OpenAI text models;
- future LibreChat upgrades can preserve these changes with a predictable rollback path.

## Current State and Root Causes

LibreChat already stores provider keys by authenticated `userId`, encrypts their values, and treats a missing `expiresAt` field as permanent. The client currently defaults the expiration selector to 12 hours and sends the selected timestamp to the server. The server accepts that timestamp, so hiding the selector alone would not enforce the deployment policy.

The current Chinese title prompt does not contain the `{convo}` template variable. With `titleMethod: completion`, the title chain therefore sends only the instruction to the model and omits the conversation. Recent database records confirm that the resulting titles paraphrase the instruction instead of describing the user message.

The OpenAI endpoint submenu renders endpoint-grouped model specifications before the endpoint's ordinary models. Because `GPT Image 2` is grouped under `openAI`, it is displayed first.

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

### Image Model Ordering

Within an endpoint submenu, render the endpoint's ordinary models before its endpoint-grouped model specifications. The existing OpenAI grouping remains intact, so users still find `GPT Image 2` inside OpenAI without an additional nested group. With the current configuration, this places the four text models first and `GPT Image 2` last.

This ordering rule applies consistently to any future model specification grouped under an endpoint. Global search behavior is unchanged.

## Testing

- Add a keys route test proving that a client-supplied expiration is ignored and `expiresAt: null` reaches the database method.
- Add or extend model selector tests proving ordinary endpoint models render before grouped model specifications.
- Run focused API and client tests, formatting checks for changed files, and the production client build.
- Validate `librechat.yaml` with the project's configuration schema.
- After deployment, verify HTTPS, container health, recent API logs, permanent key records, a newly generated Chinese title, and the visible OpenAI model order.

## Deployment and Rollback

Build a custom LibreChat image from this repository and assign an immutable tag containing the upstream version and customization revision, for example `librechat-custom:v0.8.7-1`. Update `compose.cloud.yml` to use that exact tag. Do not deploy the customized API with `latest`.

Before changing the running service, back up `compose.cloud.yml`, `librechat.yaml`, and the relevant MongoDB data. Keep the previously deployed image tag locally. Rollback consists of restoring the previous Compose image tag and recreating only the API service; database schema changes are not required by this customization.

## Upgrade Strategy

Keep the customization as small, focused Git commits on a dedicated branch. For each LibreChat upgrade:

1. Fetch the desired upstream release tag and create an upgrade branch.
2. Rebase or cherry-pick the customization commits onto that release, resolving only genuine upstream conflicts.
3. Run the focused tests, full client build, and configuration validation before deployment.
4. Build a new immutable image tag such as `librechat-custom:v0.8.8-1`.
5. Deploy the new tag, run smoke tests, and retain the previous tag until the new version has been stable.

The repository should be backed by a private Git remote so the customization and upgrade history are not stored only on the workstation or server.
