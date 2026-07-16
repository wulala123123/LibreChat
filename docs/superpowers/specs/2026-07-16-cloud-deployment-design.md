# LibreChat Cloud Deployment Design

## Objective

Deploy LibreChat on the existing GCP instance `instance-20260710-012351` and serve it at `https://llm.webui123.xyz` without disrupting the existing Nginx Proxy Manager or sub2api services.

## Target Environment

- Public IP: `136.110.120.0`
- Machine: GCP `e2-medium`, 2 vCPU, 3.8 GiB RAM
- Disk: 28 GiB total, about 21 GiB currently available
- OS: Ubuntu 25.10
- Existing listeners: Nginx Proxy Manager on ports 80 and 443; sub2api on loopback port 8080
- Existing Docker network: `proxy`

Ubuntu 25.10 is end-of-life. The LibreChat deployment must not perform a distribution upgrade because that could disrupt existing services. A separate, backed-up OS migration to Ubuntu 26.04 LTS should be scheduled after the application deployment.

## Selected Approach

Use LibreChat's stable prebuilt Docker image with the repository's standard Compose stack plus a cloud-specific override. Do not build the source tree on the server and do not use `deploy-compose.yml`, whose bundled Nginx would conflict with the existing proxy on ports 80 and 443.

The override will:

- select `registry.librechat.ai/danny-avila/librechat:latest`;
- bind LibreChat to `127.0.0.1:3080` for local health checks;
- bind the admin panel to `127.0.0.1:3000`;
- attach LibreChat and the admin panel to the existing external `proxy` network;
- mount `librechat.yaml` into the API container;
- keep MongoDB, Meilisearch, PostgreSQL, and the RAG API private to the Compose network.

## Configuration And Secrets

The deployment will create `/opt/librechat/.env` from `.env.example` and generate unique values for:

- `CREDS_KEY`
- `CREDS_IV`
- `JWT_SECRET`
- `JWT_REFRESH_SECRET`
- `MEILI_MASTER_KEY`
- `ADMIN_PANEL_SESSION_SECRET`

The public application URLs will use `https://llm.webui123.xyz`. Initial registration will remain enabled only until the first administrator account is created, then `ALLOW_REGISTRATION` will be set to `false`.

The application configuration will start with the minimal valid `librechat.yaml` version from the checked-out repository. AI provider credentials can be supplied by users through the UI or added later as server-managed secrets.

## Resource And Data Handling

Create a 2 GiB swap file before starting the stack. Persistent data will remain under `/opt/librechat` and in the Compose-managed PostgreSQL volume. Existing containers, networks, and files outside `/opt/librechat` will not be modified during application deployment.

Backups must cover `.env`, `librechat.yaml`, `data-node`, `uploads`, `images`, `meili_data_v1.35.1`, and the PostgreSQL volume or a logical PostgreSQL dump.

## Deployment Sequence

1. Recheck memory, disk, ports, Docker, and existing containers.
2. Create and enable a 2 GiB swap file if no swap exists.
3. Clone the current repository into `/opt/librechat`.
4. Generate `.env`, secrets, `librechat.yaml`, and the cloud Compose override.
5. Validate the merged Compose configuration.
6. Pull stable images and start the stack.
7. Verify container state, API logs, and `http://127.0.0.1:3080` from the server.
8. Add the Nginx Proxy Manager host for `llm.webui123.xyz` and issue a TLS certificate.
9. Verify HTTPS from outside the server, including login and streaming responses.
10. Register the first administrator, disable public registration, and re-verify login.

## Failure Handling

- If image pulls or startup exhaust memory, stop only the LibreChat Compose project and inspect memory before retrying.
- If a port or network conflict appears, leave existing containers untouched and adjust only the LibreChat override.
- If any service fails health checks, keep the application private and do not configure the public proxy until local checks pass.
- Preserve generated encryption keys across all restarts and upgrades; changing them can make stored credentials unreadable.

## Verification

Deployment is complete only when:

- all required LibreChat containers are running;
- the API responds successfully on `127.0.0.1:3080`;
- existing Nginx Proxy Manager and sub2api containers remain healthy;
- `https://llm.webui123.xyz` presents a valid certificate and loads LibreChat;
- authentication and a basic streaming request work through the public proxy;
- MongoDB, Meilisearch, PostgreSQL, and admin ports are not exposed publicly.
