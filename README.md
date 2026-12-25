# Albatross

Albatross is a companion that reads the accounts you connect, brings you the few things that need you, and does the work after you say yes.

It has three main places. **Home** shows what to decide. **Inbox** shows the mail of every connected account. **Ask** is the conversation, and it starts work that continues in the background. The calendar, files, plans, and mail agents are one step away.

![Home, with invented data: the items that need you, each with one button, beside the schedule of the day](docs/images/home.jpg)

<!-- Make this picture only from the synthetic preview, never from a real account. -->

## Why it is more than a chat

A companion that is only a chat can tell you about your day. It cannot show you your day. Albatross has both parts in one app:

- **Your real mail and calendar.** Read, search, reply, and plan in the same place as the conversation.
- **Items that end in an action.** Each item on the Needs you list has a button: reply, answer, finish, or do it later.
- **Work that you hand over.** Albatross works on a step in the background and comes back with the result.
- **Files that you can edit.** It writes documents, spreadsheets, and slide decks, and you change them in the app.
- **You decide.** Albatross asks before it sends something to another person. Many other changes have an Undo.

To see what works for your account, open Ask and choose **What Albatross can do**. The list comes from [`lib/capabilities/catalog.ts`](lib/capabilities/catalog.ts). A test makes sure that each entry points to a tool that exists.

This repository contains the Next.js web app, its Convex backend, and the native apps for iPhone, iPad, and Mac.

## See it with invented data

You need [Bun 1.3.11](https://bun.sh). You do not need an account or a key.

```bash
bun install --frozen-lockfile
bun run build
bun run dev:preview
```

Open **http://localhost:18847**. The preview shows the real app with an invented mailbox, calendar, and brief. It sends no mail and it calls no model. The build step makes the fonts that the preview reads. Set `ALBATROSS_PREVIEW_PORT` to use another port.

## Email and follow-ups

Open an Area to see its mail. Use **Ask about mail** for the whole inbox or select conversations to ask about a specific decision. **Watch for reply** tracks an outgoing message and links you back to the answer. On iPhone, the [Inbox widget](docs/inbox-widget.md) shows who needs a reply and closes a conversation without the app. See [Area mail and follow-ups](docs/area-mail-and-follow-ups.md) for the workflow, background checks and privacy boundaries.

## Run it with your own accounts

To run it with real mail, you need your own accounts for these services:

| Account | Why | Necessary |
| --- | --- | --- |
| [Convex](https://convex.dev) | Database, live queries, and scheduled jobs | Yes. A local backend is enough for development. |
| [Clerk](https://clerk.com) | Sign-in | Yes |
| [Nylas](https://www.nylas.com) | Connects Google, Microsoft, iCloud, and IMAP mail, and their calendars | Yes, for real mail |
| [OpenRouter](https://openrouter.ai), OpenAI, or Anthropic | The model that reads, drafts, and plans | One of them |
| A host for a Node.js server | Runs the web app. Production uses [Railway](https://railway.com). | Yes, to host it |
| [Browserbase](https://www.browserbase.com) | Web research, and steps on web sites | No |
| Google Cloud and Microsoft Entra apps | Google Drive and OneDrive files | No |
| Slack, Atlassian, and Bitbucket apps | Search in those tools | No |
| [Resend](https://resend.com) | Email notifications | No |
| Apple Developer Program | Native apps on a device, and push | No |
| A Collabora server | Full Word, Excel, and PowerPoint editing | No |

These services can cost money. The model is usually the largest cost, because Albatross reads new mail as it arrives.

### Configure

Use **Bun 1.3.11**, matching `package.json` and CI. Node.js is also used by repository tooling.

```bash
bun install --frozen-lockfile
cp .env.example .env.local
```

Configure `.env.local` for your development services:

| Service | Configuration |
| --- | --- |
| Convex | `NEXT_PUBLIC_CONVEX_URL` and `LAB86_CONVEX_INTERNAL_SECRET`. Set the same internal secret on the Convex deployment. |
| Clerk | `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` and `CLERK_SECRET_KEY`. Configure the Clerk `convex` JWT template and set `CLERK_JWT_ISSUER_DOMAIN` on Convex. |
| App origin | Set `LAB86_MAIL_PUBLIC_URL=http://localhost:3000` for local callbacks. |
| Mail | Nylas credentials and webhook configuration from `.env.example`. Users connect their own provider accounts through the app. |
| AI | At least one of `OPENROUTER_API_KEY`, `OPENAI_API_KEY`, or `ANTHROPIC_API_KEY`. The runtime prefers OpenRouter, then OpenAI, then Anthropic. |

[`.env.example`](.env.example) also documents optional cloud-file OAuth, push notifications, billing, and embedded Office editing. [The hosted setup runbook](docs/hosted-release-runbook.md) covers provider configuration.

Configure a local Convex backend on first use with `bunx convex dev --configure --dev-deployment local`.
Verify its local target, then run Convex and the app in separate terminals:

```bash
bun run convex:dev
```

```bash
bun run dev
```

Open **http://localhost:3000**. To use another port, add `-p`, for example `bun run dev -p 18839`, and update `LAB86_MAIL_PUBLIC_URL` to match. Bind to `localhost`, not `127.0.0.1`: with `127.0.0.1`, Next 16 dev cannot proxy page renders.

Preview fixtures and browser verification scripts live in `scripts/`.

## Checks

```bash
bun run typecheck
bun run lint
bun test
bun run build
```

CI runs these checks and collects coverage with `bun run test:coverage`. Run a focused test with `bun test tests/<name>.test.ts`. Behavioral, state, data, routing, and contract changes require focused regression coverage.

## Repository map

| Path | Purpose |
| --- | --- |
| `app/` | Next.js routes, API handlers, authentication entry points, and global styles |
| `components/shell/` | App navigation, assistant workspace, shortcuts, and theme providers |
| `components/albatross/` | Areas, Work detail, guided steps, and related controls |
| `components/report/` | Daily Brief rendering and its interactive document canvas |
| `components/` | Mail, calendar, tasks, files, shared controls, and assistant renderers |
| `lib/tools/` | Typed tool definitions, registration, validation, and invocation |
| `lib/capabilities/` | The tested catalogue of what Albatross can do, and its order for one user |
| `lib/ai/`, `lib/albatross/`, `lib/narrative/`, `lib/brief/` | Assistant orchestration, work planning, context, and briefing logic |
| `lib/nylas/`, `lib/mail/`, `lib/calendar/`, `lib/documents/`, `lib/mcp/` | Provider integrations and domain services |
| `convex/` | Persistent data, queries, mutations, scheduled jobs, and generated bindings |
| `lib/mobile/v1/`, `docs/mobile/openapi/` | Native API contract and generated OpenAPI documents |
| `apps/ios/` | Native iOS and macOS apps and the MobileAPI package |
| `tests/`, `scripts/` | Regression coverage, previews, generators, and verification tooling |
| `public/vendor/` | Pinned browser assets with their licenses and notices |

Mail reads use the per-user Convex corpus; Nylas provides connected-account transport. The assistant and UI share tools exposed through `GET /api/tools` and `POST /api/tools/[name]`. The assistant stream lives at `/api/agent`. Tool-specific approval, authorization, and undo rules live alongside the tool implementations.

Tool registrations in [`lib/tools/index.ts`](lib/tools/index.ts), model defaults in [`lib/ai/client.ts`](lib/ai/client.ts), and the version in [`package.json`](package.json) are the sources of truth.

## Releases and operations

For a local production build:

```bash
bun run build
bun run start
```

Production is the only permanent hosted environment. Open feature PRs directly against `main`,
pass CI and CodeRabbit review, then merge. GitHub Actions deploys Convex before Railway and manages
release versions. Railway uses `bun run start:railway`, which binds to `0.0.0.0` and the supplied `PORT`.
Use isolated local development for experiments; see the [release runbook](docs/hosted-release-runbook.md).

- [Hosted setup, releases, rollback, and recovery](docs/hosted-release-runbook.md)
- [Google Drive and AI Office operations](docs/google-drive-office-runbook.md)
- [Embedded document editor setup and verification](docs/deployment/documents.md)
- [Granola MCP integration](docs/granola-mcp-integration.md)
- [Native app setup](apps/ios/README.md)
- [Xcode Cloud and TestFlight](docs/mobile/xcode-cloud-testflight.md)

Historical web plans, research notes, and handoffs are available in Git history. Current operational docs, native-client documentation, and license/attribution files remain in the repository.

## Contributing

Follow [`AGENTS.md`](AGENTS.md) and [`CLAUDE.md`](CLAUDE.md) for ownership and testing requirements. Claude owns the native Apple clients and the mobile v1 contract. Claude and Codex share the web UI. Preserve the web design system and density, and include Mobbin plus browser research in PRs that materially change a web surface.

## License

This repository has no license file. You can read the code, but no permission to use, change, or share it is given yet.

The favicon uses the MIT-licensed Iconify Feather `fe:mail` icon by Megumi Hano. Artwork and vendored assets retain their attribution and license files under `public/`.
