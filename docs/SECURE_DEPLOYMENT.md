# QuizBurg transport and deployment security

This document explains how QuizBurg protects browser traffic in the Reclaim
deployment, how requests reach the application containers, and which security
responsibilities remain outside HTTPS.

## Architecture

```mermaid
flowchart TD
    Browser["Browser"]
    Caddy["Frontend container: Caddy"]
    React["React static application"]
    API["Backend container: FastAPI / Uvicorn"]
    DB[("MySQL")]
    Auth0["Auth0"]

    Browser -->|"HTTPS: pages and /api requests"| Caddy
    Browser <-->|"WSS: /ws connections"| Caddy
    Browser <-->|"HTTPS: login and token renewal"| Auth0

    Caddy -->|"Serve files"| React
    Caddy -->|"HTTP on private Docker network"| API
    Caddy <-->|"WebSocket on private Docker network"| API
    API <-->|"Private database connection"| DB
    API -->|"HTTPS: public keys and user profile"| Auth0
```

Only the Caddy frontend publishes host ports. FastAPI and MySQL are reachable
through the private Docker network and are not published directly by the
Compose configuration.

## HTTPS setup

Production uses the following deployment values:

```dotenv
APP_PORT=80
APP_HTTPS_PORT=443
APP_SITE_ADDRESS=quizburg.us.reclaim.cloud
CORS_ORIGINS=https://quizburg.us.reclaim.cloud
```

`APP_SITE_ADDRESS` is passed to Caddy by `compose.yaml`. Because the value is a
public hostname rather than `http://localhost`, Caddy enables automatic HTTPS:

1. Ports 80 and 443 on the Reclaim Docker host reach the frontend container.
2. Caddy completes the ACME domain-validation challenge.
3. Caddy obtains a publicly trusted TLS certificate for the hostname.
4. Caddy stores certificate state in the persistent `caddy-data` volume.
5. Caddy renews the certificate automatically before it expires.
6. Browser traffic is encrypted until it reaches Caddy, where TLS terminates.

The deployment does not manually create certificates and does not use Certbot.
The Reclaim environment supplies the public host and networking; Caddy manages
the certificate and HTTPS service inside the frontend container.

The deployment must preserve the `caddy-data` volume. Removing it does not
expose application secrets, but it discards Caddy's certificate state and
forces certificate issuance again.

## Request routing

The Caddy configuration exposes one browser origin and routes requests by path:

```text
https://quizburg.us.reclaim.cloud/          -> React application
https://quizburg.us.reclaim.cloud/api/...   -> FastAPI
wss://quizburg.us.reclaim.cloud/ws/...      -> FastAPI WebSocket endpoints
```

`handle_path /api/*` removes the public `/api` prefix before forwarding the
request to `backend:8000`. `handle /ws/*` preserves the WebSocket path and Caddy
automatically performs the required connection upgrade.

The browser therefore does not need the private backend hostname or port. API
requests are same-origin, which also avoids mixed-content errors caused by an
HTTPS page attempting to call an insecure HTTP API.

## WSS WebSocket security

WSS is WebSocket communication carried through TLS. It provides the same
transport encryption and server-certificate validation as HTTPS.

The frontend derives its socket scheme from the API scheme:

```text
http://...  -> ws://...
https://... -> wss://...
```

Consequently, local HTTP development uses `ws://`, while the deployed HTTPS
application uses `wss://`. This applies to live-session and collaborative-editing
sockets, as well as notification sockets when that feature is enabled.

After connecting, a socket must still authenticate. The browser sends an Auth0
access token as the first protocol message, and FastAPI validates it before
allowing application commands or subscriptions. WSS protects the token in
transit; it does not replace application-level authentication or authorization.

## Auth0 and access tokens

Auth0 handles email/password authentication, email verification, password
reset, and access-token issuance. QuizBurg does not store user passwords.

The frontend sends an Auth0 bearer token to protected HTTP endpoints. The
backend accepts it only after validating:

- its RS256 signature against Auth0's published public keys;
- the token issuer;
- the configured API audience; and
- token validity, including its expiration time.

The backend then resolves the authenticated identity to an account and applies
route-specific permissions such as active class membership, organizer access,
quiz ownership, collaboration access, or session participation.

The deployed origin must appear in the Auth0 Single Page Application settings:

- Allowed Callback URLs;
- Allowed Logout URLs; and
- Allowed Web Origins.

The frontend needs the Auth0 domain, client ID, and API audience. These values
identify public OAuth resources and are compiled into the frontend; the SPA
does not use an Auth0 client secret.

## CORS

The backend is configured with:

```dotenv
CORS_ORIGINS=https://quizburg.us.reclaim.cloud
```

This allows browser requests from the deployed frontend origin and rejects
cross-origin browser access from origins that are not allowed. Most production
API requests go through the same-origin `/api` proxy, but the explicit CORS
allowlist also protects direct browser access to the backend if its network
exposure changes later.

CORS is a browser policy, not authentication. Non-browser clients can still
send requests, so every protected backend endpoint must continue validating
the access token and authorization rules.

## Container and database isolation

The Compose network separates public and private services:

- Caddy publishes ports 80 and 443.
- FastAPI uses `expose: 8000`, making it available to other containers without
  publishing it to the host.
- MySQL is available to the backend on the private network.
- Database credentials are injected into the backend at runtime.
- Database credentials are not compiled into the frontend image.
- Persistent MySQL and Caddy data use Docker volumes.

Internal Caddy-to-FastAPI traffic is HTTP rather than HTTPS because it remains
inside the private Docker network. The public, untrusted network boundary is
protected by HTTPS/WSS at Caddy.

## Secrets and configuration

Production values belong in `deploy/.env`, which is ignored by Git. Do not
commit:

- database passwords;
- MySQL root passwords;
- Auth0 administrative credentials;
- SMTP credentials or Gmail app passwords; or
- exported access or refresh tokens.

The Auth0 domain, SPA client ID, and API audience are not secrets. They still
must be correct, because a mismatched domain, audience, callback URL, or web
origin prevents authentication from working.

After changing any `VITE_*` or Auth0 build argument, rebuild the frontend image
because Vite embeds those values during the production build.

## What HTTPS does and does not protect

HTTPS and WSS provide:

- encryption in transit between the browser and Caddy;
- integrity protection against modification in transit; and
- server identity verification through the TLS certificate.

They do not independently provide:

- user authentication;
- class, quiz, session, or report authorization;
- protection from malicious application code or cross-site scripting;
- database encryption at rest;
- database backups;
- protection after a token or password has been stolen; or
- secure multi-worker WebSocket coordination.

Those protections depend on Auth0 validation, backend permission checks,
careful frontend rendering, secret management, database operations, and the
deployment architecture.

## Production verification checklist

After deployment, verify:

1. `https://quizburg.us.reclaim.cloud/healthz` returns `200`.
2. `https://quizburg.us.reclaim.cloud/api/health` returns `200`.
3. The browser shows a valid certificate with no mixed-content warnings.
4. Auth0 login, callback, logout, token renewal, and password reset work.
5. Protected API calls reject missing or invalid bearer tokens.
6. Live-session, collaboration, and notification sockets connect with `wss://`.
7. An unauthorized user cannot subscribe to a protected socket or access a
   class, quiz, session, or report.
8. The backend and database ports are not publicly exposed.
9. `caddy-data` and database volumes persist across container recreation.
10. Production secrets are absent from Git history and frontend build output.

See also:

- [Deployment instructions](DEPLOYMENT.md)
- [Authentication design](AUTH.md)
- [Live WebSocket protocol](LIVE_PROTOCOL.md)

