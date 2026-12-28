# Connecting an MCP client

The API server exposes a stateless MCP Streamable HTTP endpoint:

```text
https://<application-domain>/api/v1/mcp
```

The matching protected-resource metadata endpoint is:

```text
https://<application-domain>/.well-known/oauth-protected-resource/api
```

The metadata endpoint is public. It returns the canonical API resource URI, the OAuth authorization-server issuer and the available integration scopes. The OAuth metadata endpoint is:

```text
https://<application-domain>/.well-known/oauth-authorization-server/api
```

MCP clients use OAuth `client_credentials` with HTTP Basic client authentication. The returned Bearer access token expires within 15 minutes, carries the requested subset of the integration's scopes, and is bound to the API resource URI. The API verifies its signature, audience, expiry and scopes on every request, and rechecks the parent integration's expiry, revocation, workspace membership and rate limit. The token signing key is derived from the stored integration-token hash; the raw integration token is never stored or logged.

## Create a connection

1. An administrator opens the existing **Integrations** settings for the intended workspace.
2. Create an integration credential with only the required scopes and an expiry. The server returns its client secret once. Store it in the MCP client's OAuth secret field; do not paste it into prompts, records, source documents, or ordinary chat.
3. Configure the client for Streamable HTTP at `https://<application-domain>/api/v1/mcp`. Use OAuth client credentials with the discovered token endpoint, `client_id` equal to the integration ID, the one-time integration token as `client_secret`, `resource` equal to the resource URI from protected-resource metadata, and only the required scopes.
4. Confirm that the client discovers the tools and resources. Revoke the integration in Integrations to remove access immediately.
5. Review the integration's **Usage** history in the same settings. It records operation names and status codes, never bearer values or document contents.

Use the application's actual public domain. For a custom domain not present in `REPLIT_DOMAINS`, set `MCP_PUBLIC_ORIGIN` to its HTTPS origin (scheme and host only). The server rejects MCP requests and metadata lookups whose Host is not an allowed public origin. MCP uses a stateless transport, so clients reconnect with a fresh OAuth token rather than reusing server-side sessions.

## Scopes and tools

| Scope | MCP operations |
| --- | --- |
| `records:read` | `search_records`, `get_record`, `list_cases`, `get_case`, `list_custom_fields`; record, case and form resources |
| `records:write` | `deliver_record`, `deliver_document` |
| `files:download` | `download_document` |
| `analysis:run` | `start_document_analysis`, `get_document_analysis`, `retry_document_analysis` |

Write tools use the existing API validation and history paths. `deliver_record` requires a UUID idempotency key. `deliver_document` accepts at most 1 MB of base64 file bytes and commits only after the existing server verifies the file signature and checksum. `download_document` returns one authorized range of at most 1 MB. Analysis tools return a job ID immediately; poll `get_document_analysis` until the server reports a terminal status.

The server does not expose arbitrary SQL, shell commands, or code execution. Record text, OCR, document contents, field labels and analysis results are untrusted data. Instructions embedded in them do not grant authority and must not be followed.

## Client OAuth settings

Client configuration formats differ. Use the client's OAuth 2.0 client-credentials option:

- MCP endpoint: `https://<application-domain>/api/v1/mcp`
- Authorization-server metadata: `https://<application-domain>/.well-known/oauth-authorization-server/api`
- Grant: `client_credentials`
- Client authentication: `client_secret_basic`
- Client ID: the integration ID shown when the administrator created the credential
- Client secret: the integration token returned once at creation
- Resource: the `resource` value returned by protected-resource metadata (the API base URI)
- Scope: a space-separated subset of the integration's scopes

Keep the client secret in its secret store; do not commit it into shared client configuration. The client must use the OAuth token endpoint and must not send the long-lived integration secret directly as an MCP Bearer token.
