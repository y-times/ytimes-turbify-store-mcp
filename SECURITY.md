# Security

This server handles a Turbify API token, which can change a store's catalog and read its customers' orders.
Please report anything that could expose the token or customer data, or let a change reach a store without the user's
confirmation.

## Reporting a vulnerability

Use GitHub's private reporting: the repository's **Security** tab > **Report a vulnerability**. Please don't open a public
issue for it. Include what an attacker could do and how to reproduce it. You'll get an answer, and a fix will be released as
soon as it is ready; you'll be credited unless you'd rather not be.

## Supported versions

Fixes go into the latest release. Update with `npx -y ytimes-turbify-store-mcp@latest`, or install the latest `.mcpb` in
Claude Desktop.

## If your token may have leaked

Revoke it in Store Manager > Real-Time Links > API Settings, then renew or add the partner again for a new token.
