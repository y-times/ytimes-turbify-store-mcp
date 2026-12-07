# Contributing

Thanks for helping. Bug reports, fixes and new features are welcome.

## Reporting a problem

Open an issue with what you asked Claude, what happened, and the error code and message if there was one.
**Never paste your API token, and leave out customer data** (names, addresses, e-mails from orders).
Security problems: see [SECURITY.md](SECURITY.md), not a public issue.

## Changing the code

You need Node.js 22 or newer (the tests run the TypeScript sources directly).

```sh
npm install
npm run typecheck
npm test            # against a local mock of the Turbify API, never a live store
npm run build       # dist/index.js
```

1. Fork the repository and make a branch.
2. Make the change, with a test in `test/` for new behaviour or a fixed bug.
3. Run the type check and the tests, then open a pull request that says what changed and why.
   The same checks run automatically on Windows, macOS and Linux.

## Rules the project keeps

- **Never guess the API.** Request shapes, field formats and error codes come from Turbify's API guides and XSD files, or from
  a live reply. Say in the pull request how you know (document and section, or "seen live on <date>").
- **Changes are previews first.** Every tool that changes a store returns a preview unless `apply: true` is given. Don't weaken
  that, the field checks, or the backup made before an applied change.
- **The token stays secret.** Never log it, never put it in an error message or a preview (previews show `***`), and never
  send it anywhere but the Turbify API hosts.
- **stdout is the MCP protocol.** Diagnostics go to stderr.
- **Plain TypeScript only** (no enums or namespaces): Node runs the sources directly in the tests.
- Keep `CHANGELOG.md` up to date for anything a user would notice.

## Testing against a live store

Only on a store you own or have permission for, and on test items and test orders. Changes to a live store are real:
deleted items are gone, custom order statuses cannot be deleted, merchant notes and tracking numbers cannot be removed,
and `email_customer: true` e-mails a real customer.

## Licence

By contributing you agree that your contribution is released under the project's [MIT licence](LICENSE).
