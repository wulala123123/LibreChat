# LibreChat Cloud Deployment Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deploy the stable LibreChat stack on `instance-20260710-012351` without disrupting existing services, then serve it at `https://llm.webui123.xyz`.

**Architecture:** Use the repository's standard `docker-compose.yml` plus a cloud override that binds application ports to loopback and joins the existing external `proxy` Docker network. Nginx Proxy Manager remains the only public listener on ports 80 and 443 and proxies the public hostname to the LibreChat container.

**Tech Stack:** Docker Engine 29, Docker Compose 5, LibreChat stable image, MongoDB 8, Meilisearch 1.35, PostgreSQL/pgvector 15, LibreChat RAG API, Nginx Proxy Manager, GCP Compute Engine.

---

### Task 1: Preflight And Memory Safety

**Files:**
- Create remotely: `/swapfile`
- Modify remotely: `/etc/fstab`

- [ ] **Step 1: Confirm the target and existing services**

Run over SSH:

```bash
hostname
cat /etc/os-release
free -h
df -h /
sudo docker ps --format 'table {{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Ports}}'
sudo ss -ltnp
sudo docker network inspect proxy >/dev/null
```

Expected: hostname `instance-20260710-012351`, about 3.8 GiB RAM, at least 18 GiB free disk, healthy `nginx-proxy-manager` and `sub2api`, and an existing `proxy` network.

- [ ] **Step 2: Create a 2 GiB swap file when no swap exists**

```bash
if ! sudo swapon --show | grep -q .; then
  sudo fallocate -l 2G /swapfile
  sudo chmod 600 /swapfile
  sudo mkswap /swapfile
  sudo swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
fi
free -h
sudo swapon --show
```

Expected: a 2 GiB swap device at `/swapfile`.

### Task 2: Repository And Persistent Configuration

**Files:**
- Create remotely: `/opt/librechat/.env`
- Create remotely: `/opt/librechat/librechat.yaml`
- Create remotely: `/opt/librechat/compose.cloud.yml`
- Reuse remotely: `/opt/librechat/docker-compose.yml`

- [ ] **Step 1: Clone the deployment repository**

```bash
sudo test ! -e /opt/librechat
sudo git clone https://github.com/wulala123123/LibreChat.git /opt/librechat
sudo chown -R wwwlu:wwwlu /opt/librechat
cd /opt/librechat
git rev-parse --short HEAD
```

Expected: `/opt/librechat` exists and is owned by `wwwlu`.

- [ ] **Step 2: Generate the environment file and unique secrets**

```bash
cd /opt/librechat
cp .env.example .env
sed -i "s|^CREDS_IV=.*|CREDS_IV=$(openssl rand -hex 16)|" .env
sed -i "s|^CREDS_KEY=.*|CREDS_KEY=$(openssl rand -hex 32)|" .env
sed -i "s|^JWT_SECRET=.*|JWT_SECRET=$(openssl rand -hex 32)|" .env
sed -i "s|^JWT_REFRESH_SECRET=.*|JWT_REFRESH_SECRET=$(openssl rand -hex 32)|" .env
sed -i "s|^MEILI_MASTER_KEY=.*|MEILI_MASTER_KEY=$(openssl rand -hex 32)|" .env
sed -i "s|^ADMIN_PANEL_SESSION_SECRET=.*|ADMIN_PANEL_SESSION_SECRET=$(openssl rand -hex 32)|" .env
sed -i 's|^DOMAIN_CLIENT=.*|DOMAIN_CLIENT=https://llm.webui123.xyz|' .env
sed -i 's|^DOMAIN_SERVER=.*|DOMAIN_SERVER=https://llm.webui123.xyz|' .env
sed -i 's|^ADMIN_PANEL_URL=.*|ADMIN_PANEL_URL=http://localhost:3000|' .env
sed -i 's|^ALLOW_REGISTRATION=.*|ALLOW_REGISTRATION=true|' .env
printf '\nUID=1001\nGID=1002\nADMIN_PANEL_SESSION_COOKIE_SECURE=false\n' >> .env
chmod 600 .env
```

Expected: all six secret variables are non-default and `.env` is mode 600. Secret values must not be printed.

- [ ] **Step 3: Create the minimal LibreChat configuration**

```yaml
version: 1.3.13
cache: true
```

Save this as `/opt/librechat/librechat.yaml`.

- [ ] **Step 4: Create the cloud Compose override**

```yaml
services:
  api:
    image: registry.librechat.ai/danny-avila/librechat:latest
    ports: !override
      - '127.0.0.1:3080:3080'
    volumes:
      - type: bind
        source: ./librechat.yaml
        target: /app/librechat.yaml
    networks:
      - default
      - proxy

  admin-panel:
    ports: !override
      - '127.0.0.1:3000:3000'
    networks:
      - default
      - proxy

networks:
  proxy:
    external: true
```

Save this as `/opt/librechat/compose.cloud.yml`.

### Task 3: Compose Validation And Startup

**Files:**
- Read: `/opt/librechat/docker-compose.yml`
- Read: `/opt/librechat/compose.cloud.yml`

- [ ] **Step 1: Validate the merged Compose configuration**

```bash
cd /opt/librechat
sudo docker compose -f docker-compose.yml -f compose.cloud.yml config --quiet
sudo docker compose -f docker-compose.yml -f compose.cloud.yml config | grep -E '127.0.0.1|3080|3000|registry.librechat.ai/danny-avila/librechat:latest'
```

Expected: exit code 0; API and admin bindings are loopback-only and the stable image is selected.

- [ ] **Step 2: Pull images**

```bash
sudo docker compose -f docker-compose.yml -f compose.cloud.yml pull
```

Expected: all required images download successfully without stopping existing containers.

- [ ] **Step 3: Start the LibreChat stack**

```bash
sudo docker compose -f docker-compose.yml -f compose.cloud.yml up -d
sudo docker compose -f docker-compose.yml -f compose.cloud.yml ps
```

Expected: LibreChat, admin panel, MongoDB, Meilisearch, pgvector, and RAG API are running.

- [ ] **Step 4: Verify local behavior and resource usage**

```bash
curl -fsS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3080/
sudo docker compose -f docker-compose.yml -f compose.cloud.yml logs --tail=120 api
sudo docker stats --no-stream
free -h
df -h /
```

Expected: HTTP 200, no startup error in API logs, existing containers remain running, and the host retains usable memory and disk.

### Task 4: Public Proxy And TLS

**Files:**
- Modify through Nginx Proxy Manager: proxy host for `llm.webui123.xyz`

- [ ] **Step 1: Verify the public DNS target**

```bash
curl -fsS 'https://cloudflare-dns.com/dns-query?name=llm.webui123.xyz&type=A' -H 'accept: application/dns-json'
```

Expected: the A record contains `136.110.120.0`.

- [ ] **Step 2: Add the proxy host in Nginx Proxy Manager**

Configure:

```text
Domain: llm.webui123.xyz
Scheme: http
Forward hostname: LibreChat
Forward port: 3080
WebSocket support: enabled
Block common exploits: enabled
Certificate: new Let's Encrypt certificate
Force SSL: enabled
HTTP/2: enabled
```

Expected: Nginx Proxy Manager accepts the host and the certificate issuance succeeds.

- [ ] **Step 3: Verify public HTTPS**

```bash
curl -fsSI https://llm.webui123.xyz/
openssl s_client -connect llm.webui123.xyz:443 -servername llm.webui123.xyz </dev/null 2>/dev/null | openssl x509 -noout -subject -issuer -dates
```

Expected: a successful HTTP response and a valid certificate for `llm.webui123.xyz`.

### Task 5: Registration Lockdown And Final Checks

**Files:**
- Modify remotely: `/opt/librechat/.env`

- [ ] **Step 1: Create the first user through the public site**

Open `https://llm.webui123.xyz`, register the first account, and confirm login. The first registered user becomes the system administrator.

- [ ] **Step 2: Disable further public registration**

```bash
cd /opt/librechat
sed -i 's|^ALLOW_REGISTRATION=.*|ALLOW_REGISTRATION=false|' .env
sudo docker compose -f docker-compose.yml -f compose.cloud.yml up -d api
```

Expected: the API container is recreated with registration disabled.

- [ ] **Step 3: Confirm no private data services are public**

```bash
sudo ss -ltnp
sudo docker ps --format 'table {{.Names}}\t{{.Ports}}'
curl -fsSI https://llm.webui123.xyz/
```

Expected: public listeners remain limited to the existing proxy on ports 80 and 443; MongoDB, Meilisearch, PostgreSQL, RAG, and the admin panel have no public bindings.

- [ ] **Step 4: Record operational commands**

```bash
cd /opt/librechat
sudo docker compose -f docker-compose.yml -f compose.cloud.yml ps
sudo docker compose -f docker-compose.yml -f compose.cloud.yml logs -f --tail=100 api
sudo docker compose -f docker-compose.yml -f compose.cloud.yml pull
sudo docker compose -f docker-compose.yml -f compose.cloud.yml up -d
```

Expected: the commands manage only the LibreChat Compose project.
