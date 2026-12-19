# Cloudflare live-origin readiness

This is a preparation document. It does not install `cloudflared`, publish a
hostname route, restart the backend, or open the canonical database.

## Reviewed local origin

The production origin serves the tracked `dist` build and proxies only `/api`
to `127.0.0.1:3001`. It binds only `127.0.0.1:8080`; Vite port 5173 and backend
port 3001 remain private. Requests using `app.andaluciaops.com` require the
`Cf-Access-Jwt-Assertion` header. The cryptographic JWT decision remains with
Cloudflare Tunnel's **Protect with Access** control.

Start it later, after the reviewed source is installed, with:

```powershell
powershell.exe -NoLogo -NoProfile -ExecutionPolicy RemoteSigned -File deployment/windows/Start-AndaluciaProductionOrigin.ps1
```

## Backend environment for a separately authorized restart

Use exact origins, never a wildcard:

```text
NODE_ENV=production
APP_ORIGIN=https://app.andaluciaops.com,http://127.0.0.1:8080,http://127.0.0.1:5173,http://localhost:5173
ANDALUCIA_TRUST_LOOPBACK_PROXY=true
```

The proxy marks only the approved public host as forwarded HTTPS. Production
cookies are Secure, HttpOnly and SameSite=Strict. The explicitly configured
loopback production-review and development origins keep local HTTP login
available. Origin headers are preserved for the backend CSRF allowlist.

## Named tunnel gate

Download the official Windows amd64 `cloudflared` release and verify its
published SHA-256 before installation. Keep the remotely managed tunnel token
outside Git and logs (prefer a restricted token file). Configure exactly one
public hostname:

```text
app.andaluciaops.com -> http://127.0.0.1:8080
```

On that hostname enable **Protect with Access**, set `required` to true, and
bind the exact Access team name and application audience tag. Set the origin
request `HTTP Host Header` to `app.andaluciaops.com`; otherwise the loopback
server will treat the request as a local diagnostic instead of requiring the
Access assertion. Save the remote configuration and verify it before starting
the connector. Do not add a bypass policy or a catch-all public service.

Immediate revocation is: stop the connector, then remove/disable the public
hostname route in Cloudflare. The local origin and application backend remain
loopback-only.

## Activation order

1. Verify Access allowlist, MFA, no bypass, team name and audience tag.
2. Install the reviewed source through the normal guarded release lifecycle.
3. Create a fresh verified backup and obtain backend restart authorization.
4. Restart the same canonical backend once with the exact environment above.
5. Verify local 5173/3001 login, Schema 028, one owner and Secure remote-cookie tests.
6. Start the production origin on 127.0.0.1:8080 and test it locally.
7. Install/configure the named connector with its private token, but keep the hostname disabled.
8. After separate route-publication approval, enable the single protected hostname.
9. Verify Cloudflare email/MFA, application login, mobile layout and authorization.

Rollback: disable the hostname, stop the connector and production origin, then
restore the previous reviewed backend environment through guarded restart. The
database is not rolled back or modified by this procedure.
