# Sub2API Image Agent Design

## Goal

Expose `GPT Image 2` in LibreChat's normal model selector. A user selects it, enters a prompt in the regular chat input, and receives a rendered image without creating or configuring an Agent.

## Constraints

- Keep LibreChat on the deployed `v0.8.7` image and avoid source-code patches.
- Route OpenAI traffic through `https://webui123.xyz/v1`.
- Require each user to supply their own sub2api API key. No shared API key is stored on the server.
- Use the deployed sub2api `0.1.151` Images API because LibreChat does not render upstream Responses API `image_generation_call` events as normal chat output.
- The user's sub2api API key group must allow image generation.

## Configuration

The built-in OpenAI endpoint will use these environment values:

```env
OPENAI_API_KEY=user_provided
OPENAI_REVERSE_PROXY=https://webui123.xyz/v1
OPENAI_MODELS=gpt-5.6-sol,gpt-5.6-terra,gpt-5.6-luna,gpt-5.5
IMAGE_GEN_OAI_API_KEY=user_provided
IMAGE_GEN_OAI_BASEURL=https://webui123.xyz/v1
IMAGE_GEN_OAI_MODEL=gpt-image-2
```

The four chat models will use the Responses API. `gpt-image-2` will not be exposed as a normal OpenAI chat model because it requires image-specific response handling.

## Shared Agent

An administrator creates one shared Agent with:

- Name and selector label: `GPT Image 2`
- Provider: built-in OpenAI endpoint
- Controller model: `gpt-5.5`
- Responses API enabled
- Tool: `OpenAI Image Tools`
- Instructions: treat each user message as an image request and call the image generation tool directly
- Access: shared with all intended LibreChat users

A `modelSpecs` entry points to the shared Agent so it appears in the normal model selector as `GPT Image 2`. The Agent remains an internal implementation detail.

## Credentials

Each user stores the same personal sub2api key in two separate LibreChat credential slots:

1. Built-in OpenAI endpoint credentials, used by the Agent's controller model and normal chat models.
2. OpenAI Image Tools credentials, used by `/v1/images/generations`.

This duplication is required by LibreChat `v0.8.7`; the two credential stores are independent.

## Verification

- Confirm all four text models appear under OpenAI and send requests to `/v1/responses`.
- Confirm `GPT Image 2` appears in the normal model selector for a non-admin user.
- Confirm a non-admin user can provide personal credentials and generate an image.
- Confirm the generated image is rendered and persisted in the conversation.
- Confirm missing credentials produce a credential prompt rather than falling back to a server key.
- Confirm sub2api records usage against the user's own API key.
- Confirm LibreChat, sub2api, and the reverse proxy remain healthy after configuration changes.

## Rollback

Remove the OpenAI and image-generation environment overrides, remove the `GPT Image 2` model spec, and restart the LibreChat API container. The shared Agent can then be deleted without affecting existing text conversations.
