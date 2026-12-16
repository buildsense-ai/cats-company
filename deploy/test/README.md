# Test Docker Deploy

This stack is the isolated Docker test environment intended for a server path
such as `/srv/catscompany-test`.

It is intentionally separated from production:

- data lives under `<test-stack-root>/data`
- compose runtime files live under `<test-stack-root>/compose`
- ports are isolated and bind to `127.0.0.1` by default:
  - MySQL: `13306`
  - API: `16061`
  - gRPC: `16062`
  - Web: `18080`

The test deploy workflow builds images in GitHub Actions, pushes them to GHCR,
and lets the server pull and run those images. The server no longer builds the
application source for this test stack.

## Optional private task inputs

Leave `CATSCO_TASK_INPUTS=0` (default) in `env/test.env` until the
[private ZOS prerequisites](../../docs/task-input.md) have been verified:
PostgreSQL ECS rentals and account allowlist, private HTTPS ZOS with no
public mapping, multipart and signed Range support, prefix cleanup and
a read timeout above 240s on every proxy for `/api/task-inputs` (the
ordinary `/api/` route may time out after 60s). Test with synthetic data in an isolated
stack first. Only then set `CATSCO_TASK_INPUTS=1` and recreate `server`
through the normal deployment. Check just the flag with
`docker compose exec -T server printenv CATSCO_TASK_INPUTS` using the
stack's usual Compose options. Never log the full environment. Reverting
to `0` also stops the sweeper; retain a prefix-scoped lifecycle policy.

## Required server files

Before running the deploy workflow for the first time:

1. Run `deploy/test/bootstrap-server.sh` on the server, or let the workflow
   create the directories automatically.
2. Create `<test-stack-root>/env/test.env`
3. Copy values from `deploy/test/env.test.example`

4. Keep `TEST_STACK_ROOT=<test-stack-root>`
5. Fill real secrets in `test.env`

To test live Shimo login, add `CATSCO_SHIMO_ACTOR_SECRET`,
`CATSCO_SHIMO_WORKER_TOKEN`, and `SHIMO_WORKER_SESSION_KEY` to the `test`
GitHub Environment. The deployment workflow synchronizes these values over
standard input, enables the `shimo` Compose profile, and uses
`http://shimo-worker:7070` for the internal Worker URL. Set the
`SHIMO_WORKER_ENABLED` GitHub Environment variable to `0` to disable it again;
the next deployment removes the profile and stale Worker credentials from
`test.env`. Keep the skill id as `arrowhaken/shimo-reader` to match XiaoBa.

The deploy workflow only touches the configured test stack root and uses:

- Docker Compose (`docker compose` plugin or legacy `docker-compose`)
- `<test-stack-root>/compose`
- `<test-stack-root>/env`
- `<test-stack-root>/data`

It does not touch production directories.

## PostgreSQL test

The dedicated MySQL profile persists the session-fork trigger prerequisite in
its server command. It does not grant the application global administrator rights.
Read [MySQL fork deployment requirements](../mysql-session-fork.md) before using
an external/shared MySQL instance or upgrading an existing test stack.

To run the test stack against PostgreSQL, copy
`deploy/test/env.test.postgres.example` to `<test-stack-root>/env/test.env` and
fill real secrets.

Important values:

```env
COMPOSE_PROFILES=
OC_DB_DRIVER=postgres
OC_DB_DSN=postgres://catsco:***@postgres.internal:5432/catsco?sslmode=prefer
```

Leaving `COMPOSE_PROFILES` empty prevents the local MySQL profile from starting.
The default `env.test.example` keeps the MySQL profile for local isolated tests.

## GitHub Environment secrets

The `test` environment used by the workflow expects:

- `SSH_HOST`
- `SSH_USER`
- `SSH_PRIVATE_KEY`
- `GHCR_USERNAME`
- `GHCR_TOKEN`

Web Push is disabled by default. To enable it, additionally configure all
three of these secrets:

- `VAPID_PUBLIC_KEY`
- `VAPID_PRIVATE_KEY`
- `VAPID_SUBJECT` (for example, `mailto:ops@catsco.cc`)

`GHCR_USERNAME` / `GHCR_TOKEN` should be able to pull packages from
`ghcr.io/<owner>/cats-company-*`. A PAT with `read:packages` is enough for the
server side pull. The workflow itself pushes images with the repository
`GITHUB_TOKEN`. The VAPID values are synchronized over SSH standard input into
the persistent `test.env`, which is hardened to owner-only mode (`0600`); when
all three are absent, the workflow removes any earlier VAPID values. Keep the
test key pair separate from production. The existing first-deploy check still
requires `test.env` to contain the rest of its real configuration.

If the test host also needs mainland egress through the relay, configure these
optional `test` secrets as a pair:

- `CATSCO_PUSH_RELAY_URL`
- `CATSCO_PUSH_RELAY_TOKEN`

They are synchronized over SSH standard input and removed when both are empty.

## Manual start

Run on the server:

```bash
cd /srv/catscompany-test/compose
docker compose --env-file /srv/catscompany-test/env/test.env pull
docker compose --env-file /srv/catscompany-test/env/test.env up -d
```

## Manual stop

```bash
cd /srv/catscompany-test/compose
docker compose --env-file /srv/catscompany-test/env/test.env down
```

## Manual deploy of a revision

```bash
GHCR_OWNER=<github-owner> GHCR_USERNAME=<ghcr-user> GHCR_TOKEN=<ghcr-token> \
  bash deploy/test/remote-deploy.sh /srv/catscompany-test <sha>
```

## Check current status

```bash
bash deploy/test/remote-status.sh /srv/catscompany-test
```
