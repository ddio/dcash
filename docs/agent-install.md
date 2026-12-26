# Installing dcash with a coding agent

This guide is written for an AI coding agent (Claude Code or similar) running on the
user's Linux desktop. A person can follow it too. The goal: the human only creates
accounts and clicks through consent screens; the agent does everything else and
verifies each step.

Tell your agent: **"Install dcash for me by following docs/agent-install.md."**

## What the human must do

The agent must ask for these and wait. Do not try to do them on the user's behalf.

1. **A Cloudflare account** (free plan).
2. **Zero Trust enabled** on that account: dashboard → Zero Trust → pick a team name →
   Free plan. This involves accepting terms, so the human does it.
3. **An API token** (dashboard → My Profile → API Tokens → Create Custom Token) with
   these Account permissions:
   - Workers Scripts: Edit
   - D1: Edit
   - Access: Apps and Policies: Edit
   - Access: Service Tokens: Edit
   - Access: Organizations, Identity Providers, and Groups: Edit
   - Account Settings: Read
4. **The login email** they will use on their phone.
5. **The path to their GnuCash book.**

Ask the human to put the token in `worker/.cloudflare.env` themselves rather than
pasting it into the chat:

```
CLOUDFLARE_API_TOKEN=...
CLOUDFLARE_ACCOUNT_ID=...
```

## Rules for the agent

- **Never print secrets.** The API token and the service token secret must not appear
  in chat or command output. Write them straight to files with mode 600.
- **Never write to the real book while testing.** Use a copy. The only code path that
  may write the real book is `dcash-sync run`, after the checks below pass.
- **Stop and report** when a precondition fails. Do not work around it.
- Only create resources for this project. Do not modify or delete other Workers, D1
  databases or Access applications in the account.

## Step 0: check preconditions

Stop with a clear message if any of these fail.

```sh
gnucash --version                       # tested with 4.8; newer versions should work
/usr/bin/python3 -c "import gnucash"    # needs the distro package python3-gnucash
file "$BOOK"                            # must say "SQLite 3.x database"
```

- If the book is XML (the GnuCash default), the user must first do
  *File → Save As → Data Format: sqlite3* in GnuCash. Do not convert it for them.
- Flatpak or Snap GnuCash has no usable Python bindings. Stop and say so.
- macOS is untested. MacPorts ships the bindings as separate ports (`py312-gnucash` and
  similar), but `sync/dcash-sync` hard-codes `/usr/bin/python3`, and the launcher wrapper
  and notifications are Linux-only. Tell the user before attempting it.
- Windows is not supported: the official installer has no bindings.
- Run the tests: `cd sync && /usr/bin/python3 -m unittest discover tests`.
  They build a temporary book through the bindings; all must pass.

## Step 1: deploy the Worker

```sh
cd worker
npm install
cp wrangler.example.toml wrangler.toml
```

Pick a hard-to-guess Worker name such as `dcash-` plus six random characters and set it
as `name` in `wrangler.toml`. The name becomes part of the public URL, and this
repository is public, so the default name is easy to guess.

```sh
npm run cf -- d1 create dcash     # copy database_id into wrangler.toml
npm run db:remote
npm run deploy
```

**Checkpoint:** `curl -s https://<name>.<subdomain>.workers.dev/` must return HTTP 503
with `{"error":"not_configured"}`. The Worker refuses everything until Access is set up.

## Step 2: configure Cloudflare Access through the API

Base URL: `https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/access`,
header `Authorization: Bearer $CLOUDFLARE_API_TOKEN`.

1. `GET /organizations` → `result.auth_domain` is the team domain
   (`<team>.cloudflareaccess.com`).
   - Error `access.api.error.not_enabled`: the human has not enabled Zero Trust yet.
   - Error `Authentication error` or code 1010 `auth.forbidden` on any call below: the
     token lacks one of the three Access permissions. Ask the human to edit the token.
2. `GET /identity_providers`. If none has `type: "onetimepin"`, create it:
   `POST /identity_providers` with `{"name":"One-time PIN","type":"onetimepin","config":{}}`.
   A new account has no login method at all, and the application cannot be used without one.
3. `POST /service_tokens` with `{"name":"dcash-sync","duration":"87600h"}`.
   The response contains `client_id` and `client_secret`. **The secret is shown only
   once.** Write both directly into `~/.config/dcash/config.json` (mode 600) in the same
   script that makes the call. Keep `result.id` for the policy below.
4. `POST /apps` with:
   ```json
   {"name":"dcash","type":"self_hosted","domain":"<name>.<subdomain>.workers.dev",
    "session_duration":"720h","allowed_idps":["<onetimepin id>"],
    "auto_redirect_to_identity":true,"app_launcher_visible":false}
   ```
   Keep `result.id` and `result.aud`.
5. `POST /apps/<app id>/policies` twice:
   ```json
   {"name":"owner email","decision":"allow","precedence":1,
    "include":[{"email":{"email":"<login email>"}}]}
   ```
   ```json
   {"name":"desktop sync","decision":"non_identity","precedence":2,
    "include":[{"service_token":{"token_id":"<service token id>"}}]}
   ```
6. Fill `wrangler.toml`: `ALLOWED_EMAIL`, `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`,
   `SYNC_CLIENT_ID` (the service token's `client_id`). Run `npm run deploy` again.

**Checkpoints** (all must hold before any data is uploaded):

```sh
curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' https://<host>/
# 302 to https://<team>.cloudflareaccess.com/...
curl -s -o /dev/null -w '%{http_code}\n' https://<host>/sync/manifest
# 302, not 200
curl -s -o /dev/null -w '%{http_code}\n' -H 'cf-access-jwt-assertion: a.b.c' https://<host>/api/bootstrap
# 302, not 200
```

## Step 3: configure the desktop

`~/.config/dcash/config.json` (mode 600):

```json
{
  "book": "/absolute/path/to/book.gnucash",
  "api_base": "https://<name>.<subdomain>.workers.dev",
  "access_client_id": "<client_id>",
  "access_client_secret": "<client_secret>"
}
```

Set `"currency"` if the user does not keep their books in TWD. Then:

```sh
sync/dcash-sync check       # prints the schema signature and whether writing is possible
sync/dcash-sync accounts    # show this list to the user; ask which accounts they pay from
sync/dcash-sync snapshot    # read-only: uploads the expense history
sync/dcash-sync snapshot    # second run must report 0 changed chunks
```

By default only CASH-type accounts can be chosen as the paying account, and only their
balances are uploaded. Change this only if the user asks: to offer every credit card,
set `"pay_account_types": ["CASH", "CREDIT"]`, and put a text fragment that marks retired
accounts in `pay_exclude` (accounts hidden in GnuCash are skipped already); to add just a
few more accounts (say the one bank account they transfer from), put their full names in
`pay_include`; or list exact account names in `pay_accounts` to replace the automatic pick. Balances of extra accounts go in `balance_accounts`.

Categories are the book's expense accounts. If the user also wants to record money
they advance for others (a receivable) or similar, add those account names to
`extra_accounts`; their splits are then uploaded too.

Tell the user what gets uploaded: every split in an expense account (date,
description, notes, account, amount) and the balance of the chosen cash accounts.
By default the same fields are uploaded for income splits and for transfers between the
paying accounts (withdrawals, deposits, card payments), so they can be searched too; ask
the user, and set `"snapshot_kinds": []` if they want expenses only (income account names
are still uploaded, as categories for recording income). Nothing about investments or
other asset balances.

## Step 4: hook into GnuCash

```sh
sed "s|^Exec=gnucash %f|Exec=$PWD/sync/gnucash-with-dcash %f|" \
  /usr/share/applications/gnucash.desktop > ~/.local/share/applications/gnucash.desktop
```

This is a per-user override; the system file is untouched. From now on, opening
GnuCash from the application menu writes pending phone entries first and uploads a
fresh snapshot after GnuCash closes.

## Step 5: hand over to the human

Ask the user to:

1. Open the URL on their phone and log in with the emailed code.
2. Add it to the home screen.
3. Record one small real expense.
4. Open GnuCash on the desktop. A notification says the entry is being written; the
   transaction should appear with `[dcash:…]` at the end of its notes.

The first write runs a self-test on a copy of the book and makes a compressed backup in
`~/.local/share/dcash/backups` before touching the real file.

## Troubleshooting

| Symptom | Cause |
| --- | --- |
| Site returns 503 `not_configured` | The four Access variables in `wrangler.toml` are empty or not deployed |
| Sync says authentication failed (302/403) | Service token policy missing, or `SYNC_CLIENT_ID` does not match the token |
| Login page never sends a code | The email is not the one in the allow policy; Access shows the same page either way |
| `dcash-sync check` says the book is open | GnuCash is running, or it crashed and left a row in the `gnclock` table |
| Self-test fails after a GnuCash upgrade | The bindings API or table layout changed; fix `sync/dcash_sync/bookwrite.py` or `bookread.py`, do not bypass the check |

## Uninstall

Delete the Worker, the D1 database, the Access application and the service token in
the Cloudflare dashboard; remove `~/.config/dcash`, `~/.local/share/dcash`,
`~/.local/state/dcash` and `~/.local/share/applications/gnucash.desktop`. The book
itself needs no cleanup; transactions already written stay as ordinary transactions.
