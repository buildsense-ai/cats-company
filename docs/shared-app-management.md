# Shared application management

Publishing via `POST /api/artifacts/apps` remains the sharing action. Merely
generating HTML does not add it to the catalog. An application belongs to the
publisher's owner, not to the bot that publishes it: `owner_uid` is recorded at
publication, while `agent` records the first publisher and never changes. A second
bot of the same owner can publish or update an application, and the entry stays
owned by the person; `can_manage` follows the owner. Application data permissions
remain the application's responsibility.

A publisher without a human owner does not take its applications with it. When the
publishing bot has no `bot_config.owner_id` — never written, or cleared because the
owner account was deleted — the artifact is attributed to the account that asked
for the publication, which `creator_uid` records. That is the only person the row
names, and the alternative is an application in nobody's catalogue that nobody can
manage. The fallback is the last step of the chain below, so it applies only where
the earlier steps answer with the bot itself or with nothing; an application whose
creator was never recorded stays unattributed, which is what the pre-rollout query
lists.

## Attribution on first publication

Authenticated human publishers are their own initiators. A bot publishing a new
application must now provide `source_topic_id` and `source_message_id`, referring
to the human message that requested creation/publication. The server verifies the
bot's access to that topic and reads the sender from the stored message. An
arbitrary `creator_uid` supplied by a client is never accepted.

```json
{
  "id": "order-workbench",
  "title": "订单工作台",
  "publicKey": "<application tunnel public key>",
  "source_topic_id": "<conversation containing the initiating message>",
  "source_message_id": 123
}
```

The publishing integration must attach these fields from the original conversation,
including when creation is delegated. New bot publications without a verifiable
source return `400 artifact_source_message_required` before a gateway mutation.
Existing applications remain publishable without these fields. Their creator is
unknown unless already recorded: an edit keeps it unknown, while a publication that
was never recorded — the retry of an answer that never arrived — records the
creator its source verifies.

Registering an existing id again is an update, and the account that published it
keeps the right to make it: that is how a runtime keeps its tunnel alive after a
restart. The entry does not follow the caller there — it takes the owner the
catalog resolves, so an ownerless publisher's entry stays with its creator instead
of being taken back by the bot — and presentation edits remain the owner's alone:
a publishing Agent's credential is refused there. An update does not carry
`ownerUid` unless the entry has none: the gateway answers `409 owner_mismatch` to
an owner that differs from the one it stored, and keeps the stored value when the
field is absent. A legacy entry adopts the owner the platform resolved, which is
what the gate needs to guard a private page.

Attribution is resolved before the gateway write but recorded only once the
gateway has stored the entry: a refused registration (a title the gateway will
not accept, an unusable key, a timeout) returns its error and leaves no row, so
the id stays publishable. A retry after a lost answer resolves the same source again
and writes the row the first attempt never got to write.

## Shared presentation

`GET /api/artifacts/apps` lists the caller's own applications, whoever published
them, and merges gateway app addresses with persistent platform metadata.
`?publisher=<uid>` selects the conversation's view: the applications that one
Agent published. The sidebar asks for it, so a conversation lists what its Agent
produced rather than everything the person owns; ownership is unchanged, and a
private entry of the caller's own catalogue is still listed there.
`?agent=<uid>` is a query window rather than the default scope: it must be the
caller's own bot or an accepted friend, and it then selects that person's
applications, not only the ones that one bot published. Private entries are
omitted when the window belongs to another account; the caller's own window,
including another of their bots, still lists them. Responses include `creator_uid`
when known, `description`, `icon_url`, `visibility`, and a caller-specific
`can_manage` flag. Treat absent `can_manage` as false. Never infer permission from
a local Agent label or the public gateway list.

`?names=1` adds `agent_name` and `creator_name`: the Agent that first published
the application and the person who asked for it. The catalogue belongs to the
person, so neither is implied by the conversation; the sidebar shows them under
the title. Names are opt-in because each distinct account costs a user read, and
the conversation's registry list — polled every few seconds only to match
addresses — would pay for a label it never shows. An account that cannot be read
leaves the label empty rather than failing the list, and a legacy entry with no
recorded creator has none.

`PATCH /api/artifacts/apps/<id>` replaces the presentation and accepts
`visibility`:

```json
{ "title": "订单工作台", "description": "团队订单跟进", "icon_url": "/uploads/example.png", "visibility": "private" }
```

`visibility` is `public` or `private`; omit it to keep the current value. The
application's owner edits these fields from their own session: friendship grants
nothing here, and a credential that is the publishing Agent itself is answered
`403 artifact_app_forbidden` because it is the Agent, not the person behind it.
The recorded creator is not a grant either; it is the owner only when the
publishing bot has none. Any other caller gets `404 artifact_app_not_found`, the
same answer as an unknown id, so ids cannot be probed. Editing does not grant
tunnel rotation, app deletion or ownership transfer.

Other viewers receive the same presentation on their next catalog load; already
open pages are not pushed live updates. Uploading new HTML or registering again
does not overwrite edited presentation. The generated HTML itself is unchanged.

New publications are always `public`. Re-publishing an existing id never carries
`visibility`, so it cannot flip a private application back to public; deleting and
publishing again is a new entry and starts `public` again. Private means the owner
alone: the gateway refuses the page to everyone else, a friend's `?agent=` window
does not list it, and the owner still sees it in their own list with
`can_manage: true`. A switch to `private` is reported only once the gateway answers
with the visibility the entry will actually be served under; a gateway that did not
confirm it leaves the page public and the edit answers
`artifact_visibility_not_applied` instead of claiming it saved.

The UI provides All / Manageable filtering plus an edit action on authorized
cards. It introduces no deletion, unsharing, multi-Agent sharing or application
data-permission UI.

## Rollout and verification

Both PostgreSQL and MySQL initialize `artifact_app_metadata` through `CreateSchema`.
Deploy the gateway before the platform, and deploy the backend together with the
publishing integration's source-message fields before relying on management in the
frontend. This repository change does not deploy the production service or update
externally hosted publishing skills.

An older gateway ignores `ownerUid` and `visibility` and serves every application
as public. The platform checks the answer before reporting a switch, so a
platform-first rollout refuses `private` with `artifact_visibility_not_applied`
instead of showing an application as private while its URL stayed open. Rolling the
gateway back serves every private application publicly again, so set every private
application to `public` explicitly first rather than let the rollback expose it
silently. Rolling the platform code back does not break writes, and an instance that
still writes `owner_uid = 0` is reconciled: such a row is unattributed, and the next
publication or edit from the owner claims it instead of answering 503. The
migration's `down` drops the column and its filled values, though, and re-running
`up` recomputes them from the current `bot_config`, which may differ from the first
derivation; export the column before rolling back. An entry whose recorded
`owner_uid` differs from the first publisher's current owner no longer appears in
that publisher's catalog, because the recorded row answers before the publisher
fallback.

The backfill has no ownership history to consult: before this change the platform
recorded no per-entry owner, and a legacy gateway entry carries none, so the
publisher's current owner is the only ownership the data supports. An application
published before the change therefore follows the bot that published it: its row
recorded no creator, and the creator fallback cannot invent one. Nothing
in the platform changes `bot_config.owner_id` once the bot exists —
`SaveBotConfigWithOwner` is its only writer and its `ON CONFLICT` branch updates
the endpoint and the model only — so a legacy application ends up on a bot account
in two ways: its publisher's `bot_config` row is gone, or that row still exists
with `owner_id` unset because `POST /api/admin/bots` created the bot through
`SaveBotConfig`, which never writes the column. Both leave the application where no
person manages it; a direct `UPDATE` of `owner_id` by an operator is the only way
one follows a different person, and nothing recorded the value that replaced. The
deleted case is the more visible one: `DeleteBot` removes the row and leaves the
bot's `users` row disabled, so the backfill keeps the application on the bot's own
uid, and the public URL keeps working because its gateway record carries no
`ownerUid` for the gate to check.

## Pre-rollout ownership check

Run the first two queries against the database the migration will touch. They
reproduce the backfill formula (`COALESCE(bot_config.owner_id, agent_uid)`)
without writing anything, so the affected rows are known before the deploy rather
than discovered in a support request afterwards. PostgreSQL and MySQL 8 accept the
same statements.

```sql
-- prospective owner distribution: how many applications each derivation lands
-- on, and what kind of account that owner is
SELECT COALESCE(c.owner_id, m.agent_uid) AS derived_owner, u.account_type, count(*) AS apps
FROM artifact_app_metadata m
LEFT JOIN bot_config c ON c.user_id = m.agent_uid
LEFT JOIN users u ON u.id = COALESCE(c.owner_id, m.agent_uid)
GROUP BY 1, 2 ORDER BY apps DESC;

-- the rows this deploy has to decide about: the derivation lands on something
-- that is not an active human account (missing row, bot or service account,
-- disabled user)
SELECT m.app_id, m.agent_uid, COALESCE(c.owner_id, m.agent_uid) AS derived_owner,
       u.account_type, u.state
FROM artifact_app_metadata m
LEFT JOIN bot_config c ON c.user_id = m.agent_uid
LEFT JOIN users u ON u.id = COALESCE(c.owner_id, m.agent_uid)
WHERE u.id IS NULL OR u.account_type <> 'human' OR u.state <> 0;
```

After the migration, check the owner it recorded against the author:

```sql
-- owner and author disagree: a friend published through somebody's bot, or an
-- operator re-pointed the row
SELECT app_id, agent_uid, owner_uid, creator_uid FROM artifact_app_metadata
WHERE creator_uid > 0 AND owner_uid <> creator_uid;
```

The second query is the acceptance criterion: no rows, and no `bot_config.owner_id`
edited by hand, means every application goes to the account that published it, the
person themselves for a direct publication and otherwise the owner of its bot,
which is the migration behaving as designed. Rows it returns are applications no
person manages after the deploy: they leave every account's own catalog while a
friend's `?agent=` window can still list the public ones, and their public URL keeps
serving. Re-point each one with the `UPDATE` below and keep the list, or record
that no human manages it and the URL is all that remains. A hand-edited `owner_id`
cannot be reconstructed, because nothing recorded the value it replaced.

Both queries read the derivation rather than the recorded value, so they describe
the first deployment. On a database where `owner_uid` already exists, re-run the
second one with its three `OR` conditions wrapped in parentheses and
`AND m.owner_uid = 0` appended: without the parentheses the filter binds to the
last branch only, and the query still returns rows that already have an owner.

Re-point a row with `UPDATE artifact_app_metadata SET owner_uid = ... WHERE
app_id = ...`. Permissions resolve the owner from the gateway's `ownerUid`, then
the recorded row, then the first publisher's current owner; whichever step
answers, an answer that names the publisher itself is not a person — the gateway
records the owner the platform derived, and the backfill records
`COALESCE(bot_config.owner_id, agent_uid)`, so both write the publisher when
nobody owns it — and the recorded creator answers instead. That replacement is
strict and only fires on that shape: a row whose owner is any other account is
not moved by a creator. That statement moves a legacy entry, whose gateway record
has no owner, but not one published after this change: the registry's `ownerUid`
answers first, and moving that entry means changing it in `gateway.json` as well.
Changing `bot_config.owner_id` affects entries where none of the first two
answers exists. A row whose creator was never recorded stays unattributed and is
what the pre-rollout query lists.

A row that names a different owner than the gateway `ownerUid` is a divergence
the platform does not repair by itself. Annotation settings follow the gateway
and can still be managed by its owner or the recorded creator, and delivery of an
accepted annotation falls back to the gateway before dropping it; but editing the
title, description or visibility recalculates the owner from the gateway,
`EnsureArtifactAppMetadata` answers a conflict (503), and a delete removes the
gateway entry while the row — the one that matches the recorded owner — stays, so
the id cannot be registered again. Reconcile that row with the `UPDATE` above
before managing the entry.

## Frontend catalog

The frontend reads the authenticated platform catalog in both development and
production. For an older development backend returning 404/405/501 only, it can
fall back to the public Vite catalog proxy in read-only mode. Authentication errors,
permission denials and server errors never fall back. Editing is never simulated
or stored in the browser.

For a local preview intentionally connected to a backend without management
support, set `VITE_ARTIFACT_APPS_CATALOG=public` in the ignored
`webapp/.env.development.local`. This explicitly selects the public Agent-scoped
catalog for browsing and forces `can_manage=false`. It is not an error-based
authentication fallback, and production ignores this setting. Remove it after
deploying the management backend to test real permissions and shared editing.

## Local validation

Run focused server and UI tests, the production build and build verification.
Database integration tests require `CATS_PG_TEST_DSN` or `CATS_MYSQL_TEST_DSN`.
For deployment acceptance, use an owner, an initiating colleague and an unrelated
friend: verify only the owner can edit, the colleague and the friend see saved
changes on reload, and a content republish keeps metadata and original ownership.
