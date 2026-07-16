# Sub2API Image Agent Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Route LibreChat's built-in OpenAI endpoint through sub2api and expose a shared `GPT Image 2` Agent in the normal model selector.

**Architecture:** LibreChat keeps its built-in OpenAI endpoint, but `OPENAI_REVERSE_PROXY` points to sub2api and credentials remain user-provided. A shared Agent uses `gpt-5.5` as its controller and LibreChat's OpenAI Image Tools with `gpt-image-2`; a `modelSpecs` entry presents the Agent as a normal model choice.

**Tech Stack:** LibreChat v0.8.7, Docker Compose, MongoDB, sub2api 0.1.151, OpenAI Responses API, OpenAI Images API, Nginx Proxy Manager.

---

### Task 1: Back Up And Inspect The Deployment

**Files:**
- Remote read: `/opt/librechat/.env`
- Remote read: `/opt/librechat/librechat.yaml`
- Remote create: `/opt/librechat/backups/$timestamp/.env`
- Remote create: `/opt/librechat/backups/$timestamp/librechat.yaml`

- [ ] **Step 1: Record the running versions and health**

Run:

```powershell
ssh -i "$HOME\.ssh\google_compute_engine" -o IdentitiesOnly=yes wwwlu@136.110.120.0 `
  "cd /opt/librechat && sudo docker compose -f docker-compose.yml -f compose.cloud.yml ps && sudo docker exec LibreChat npm pkg get version"
```

Expected: LibreChat reports `v0.8.7`; API, MongoDB, Meilisearch, RAG API, pgvector, and admin panel are running.

- [ ] **Step 2: Create a timestamped remote backup**

Run a single remote shell command that creates `/opt/librechat/backups/YYYYMMDD-HHMMSS` and copies `.env` and `librechat.yaml` into it with root-only permissions.

Expected: both backup files exist and have mode `600`.

### Task 2: Configure Built-In OpenAI And Image Generation

**Files:**
- Modify: `/opt/librechat/.env`
- Preserve: `/opt/librechat/librechat.yaml`

- [ ] **Step 1: Download the current environment file to a temporary local path**

Run `scp` using `C:\Users\wwwlu\.ssh\google_compute_engine` and preserve the remote file unchanged until the local edit is complete.

- [ ] **Step 2: Set the OpenAI and image environment values**

Ensure the temporary `.env` contains exactly one active line for each setting:

```env
OPENAI_API_KEY=user_provided
OPENAI_REVERSE_PROXY=https://webui123.xyz/v1
OPENAI_MODELS=gpt-5.6-sol,gpt-5.6-terra,gpt-5.6-luna,gpt-5.5
IMAGE_GEN_OAI_API_KEY=user_provided
IMAGE_GEN_OAI_BASEURL=https://webui123.xyz/v1
IMAGE_GEN_OAI_MODEL=gpt-image-2
```

Do not add `gpt-image-2` to `OPENAI_MODELS` because LibreChat cannot render it as a normal upstream Responses chat model.

- [ ] **Step 3: Upload the edited file atomically**

Upload to a temporary remote name, validate that all six lines occur exactly once, then install it as `/opt/librechat/.env` with mode `600`.

Expected: no API key value is stored; both credential variables contain `user_provided`.

- [ ] **Step 4: Recreate the LibreChat API container**

Run:

```powershell
ssh -i "$HOME\.ssh\google_compute_engine" -o IdentitiesOnly=yes wwwlu@136.110.120.0 `
  "cd /opt/librechat && sudo docker compose -f docker-compose.yml -f compose.cloud.yml up -d --force-recreate api"
```

Expected: the API container returns to `Up` state and logs contain no configuration validation error.

- [ ] **Step 5: Verify public and private routing**

Run unauthenticated requests against `/v1/models`, `/v1/responses`, and `/v1/images/generations` at `https://webui123.xyz`.

Expected: all return `401`, confirming the routes exist and require a sub2api key. `https://llm.webui123.xyz` returns `200`.

### Task 3: Create And Share The Image Agent

**Files:**
- Create through LibreChat API/UI: shared Agent record

- [ ] **Step 1: Open LibreChat using the existing administrator browser session**

Navigate to `https://llm.webui123.xyz`, open `My Agents`, and start a new Agent.

Expected: the Agent builder opens under an administrator account.

- [ ] **Step 2: Configure the Agent**

Set:

```text
Name: GPT Image 2
Provider: OpenAI
Model: gpt-5.5
Use Responses API: enabled
Tool: OpenAI Image Tools
```

Use these instructions:

```text
Treat every user message as an image-generation request. Call the OpenAI image generation tool immediately using the user's request as the image prompt. Do not answer with a proposed prompt instead of calling the tool. After the tool returns, keep the response concise because the generated image is already displayed in the conversation.
```

Expected: the Agent saves successfully without a server-side API key.

- [ ] **Step 3: Share the Agent**

Set the Agent's visibility/access so both existing LibreChat users can discover and use it.

Expected: the non-admin user's permission-filtered Agent list includes `GPT Image 2`.

- [ ] **Step 4: Record the Agent ID**

Read the saved Agent's `agent_id` from the Agent URL or the Agent API response. It must match `agent_[A-Za-z0-9_-]+`.

### Task 4: Add The Agent To The Normal Model Selector

**Files:**
- Modify: `/opt/librechat/librechat.yaml`

- [ ] **Step 1: Add the model specification**

Preserve `version: 1.3.13` and `cache: true`, then add the saved Agent ID:

```yaml
modelSpecs:
  list:
    - name: "gpt-image-2"
      label: "GPT Image 2"
      description: "Generate images in a normal LibreChat conversation"
      group: "openAI"
      groupIcon: "openAI"
      preset:
        endpoint: "agents"
        agent_id: "$agentId"
```

Build this YAML only after assigning the exact Task 3 ID to `$agentId`; interpolate the variable before upload and confirm the deployed value starts with `agent_`.

- [ ] **Step 2: Validate and install the YAML**

Upload the edited YAML to a temporary remote name. Parse it inside the LibreChat image or with the repository's configuration loader, then install it as `/opt/librechat/librechat.yaml`.

Expected: configuration validation succeeds with no bypass flag.

- [ ] **Step 3: Recreate the API container**

Run the same Docker Compose `up -d --force-recreate api` command from Task 2.

Expected: API starts normally and logs `Custom config file loaded` without schema errors.

### Task 5: Verify User Experience And Rollback Readiness

**Files:**
- Read: LibreChat startup and endpoint responses
- Read: Docker service state and recent logs

- [ ] **Step 1: Verify the selector**

Refresh LibreChat as administrator and as the non-admin user.

Expected: both users see `GPT Image 2` in the normal selector and can select it without opening the Agent builder.

- [ ] **Step 2: Verify personal credential handling**

Select a normal OpenAI text model with no saved key, then select `GPT Image 2` with no saved Image Tools key.

Expected: LibreChat requests personal credentials in both cases and never silently uses a server key.

- [ ] **Step 3: Verify image generation after the user supplies a key**

With a sub2api key whose group has `allow_image_generation=true`, request `生成一张蓝天雪山的图片`.

Expected: sub2api receives `/v1/images/generations` with model `gpt-image-2`; LibreChat renders and persists the image in the conversation.

- [ ] **Step 4: Run final service checks**

Verify Docker health, `https://llm.webui123.xyz`, HTTPS certificate status, public port exposure, and recent LibreChat/sub2api error logs.

Expected: all existing services remain healthy and no new private service port is exposed.

- [ ] **Step 5: Confirm rollback artifacts**

List the backup directory created in Task 1 and record its path in the deployment handoff.

Expected: restoring the two backup files and recreating the API container returns LibreChat to the pre-change configuration.
