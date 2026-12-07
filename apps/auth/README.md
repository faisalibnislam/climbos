# climbOS sign-in (Convex)

Google sign-in and the team's invite list for the climbOS Mac app (owner decision 2026-12-01). Convex project `climbos-auth` in the faisal-islam team. Not Supabase.

- **Who can sign in:** the Owner and anyone an Owner or Admin invited. `OWNER_EMAIL` (faisalibnislam@gmail.com) only makes the first Owner, while nobody holds the role; after a hand-over the stored roles decide. Everyone else gets `not_invited`, and the Mac shows "You need an invite to sign in."
- **Joining:** a signed-in, invited person's Mac receives the team's join bundle (team id, sync key, relay). The Owner's Mac uploads it (`POST /team`). It is stored sealed with `TEAM_BUNDLE_KEY` (AES-256-GCM). This means Convex can hand out the team key; that was the owner's choice for one-click joining.
- **Removing someone** marks them removed and revokes every session they have, so their Macs stop at the next check.

## Sign-in flow

1. The Mac starts a loopback server on `127.0.0.1:<port>` and opens `GET <site>/google/start?port&state&challenge` in the browser (`challenge` = base64url SHA-256 of a PKCE verifier only the Mac knows).
2. Google returns to `GET <site>/google/callback`. Convex exchanges the code, verifies the ID token (issuer, audience, `email_verified`), stores a one-time ticket, and sends the browser to `http://127.0.0.1:<port>/climbos/google?state&ticket` (or `&error=cancelled|google|unverified`).
3. The Mac posts `{ticket, verifier, deviceId, deviceName}` to `POST <site>/session/redeem`: `{status: "ok", session, email, name, role, team}`, `403 {status: "not_invited", email}`, or `400 {status: "expired"}`.

## Routes (bearer = the session token)

| Route | Who | Does |
|---|---|---|
| `POST /session/check` | any | `{status, email, role, name}`, or 401 when signed out, revoked or removed |
| `POST /session/signout` | any | revokes this session |
| `GET /people` | members | the team list (Owner, Admins, Members; invited and active) |
| `POST /people/invite` `{email, role}` | Owner, Admin | invite as `admin` or `member` |
| `POST /people/role` `{email, role}` | Owner, Admin | change an Admin or Member's role |
| `POST /people/remove` `{email}` | Owner, Admin | remove (never the Owner), sign out their Macs |
| `POST /people/transfer` `{email}` | Owner | hand the team to an active Admin or Member; the old Owner becomes an Admin |
| `POST /team` `{teamId, teamKey, connectionsKey, unsubscribeSecret, relayUrl}` | Owner | store the join bundle |

## Environment (Convex dashboard or `npx convex env set`)

`OWNER_EMAIL`, `TEAM_BUNDLE_KEY` (32 random bytes, base64), `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` (Google Cloud project `climbos`, OAuth client "climbOS Mac sign-in (Convex)", redirect URI `<site>/google/callback`). The owner enters the secret; nobody else.

```bash
pnpm --filter @climbos/auth dev       # push to the dev deployment (hallowed-walrus-849)
pnpm --filter @climbos/auth deploy    # production deployment
```
