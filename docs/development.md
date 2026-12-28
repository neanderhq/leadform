# Development

The Express server is `server.js`, browser code is `public/`, and schema initialization is `db/schema.mjs`. `project.json` records this published template's identity; it is
not a deployment configuration or an acceptance/payment record.

Use Node 22.23.2 from `mise.toml`.
Run `npm ci` from the repository root. Python 3 and
`python3 -m pip install PyYAML==6.0.3` are also needed for repository/deployment checks.
Follow the existing [README](../README.md) database and environment instructions;
do not substitute a live database for a development database.

| Command | Purpose |
| --- | --- |
| `npm run dev` | Existing local development server |
| `npm run check` | JavaScript syntax checks |
| `npm run test` | Existing app-specific unit and contract tests |
| `npm run test:policy` | Repository, workflow and runtime-pin contract |
| `npm run build` | Existing production build |
| `npm run verify` | All four source checks above, including build |
| `npm run test:production` | Existing built-image smoke suite; isolated database required |

`.neander/compose.yaml` is the deployment recipe; `.neander/Dockerfile` builds
the image. Read `docs/deployment-contract.md` where present and the existing
`.neander/blocks/` guides before extending database/auth capabilities.
`.neander/template.yaml` owns catalog metadata and initialization.
Keep these contracts, migrations, fictional sample data and tests together when
runtime needs change. Local credentials belong in ignored environment files.

Use feature branches and PRs with the included PR template. The default branch
requires passing repository/app/runtime and security checks plus maintainer
review. CODEOWNERS identifies the reviewer; it grants no repository access.
GitHub Actions runs untrusted code with read-only permissions and no saved checkout
credentials. Do not put private publisher/cloud credentials in public workflows.

This existing repository remains public under its current MIT license. New client
projects created from the private starter stay private through delivery review;
their publication is a separate owner decision. Commercial scope, prices and
freelancer negotiations belong outside source repositories.

## Workspace setup

On a published app’s home page, the owner enters the email they used to publish in Neander. The sign-in link confirms the email before the owner chooses a password. The first workspace asks for a name. Existing owner passwords are migrated into the workspace database. Existing forms keep their
drafts, responses and publication state during the upgrade. The owner can
name an existing workspace from Workspace settings. Respondents open a link or
embed without an owner session.

## Optional email alerts

The Compose recipe declares managed email for the app. Neander supplies the
default AWS SDK credentials, region, assigned sender and SES configuration set.
No app-owned provider key or external provider account is required.

In Workspace settings the owner saves an authorized recipient address. This
sends no email and does not opt in a form. Enable alerts for individual forms
from Results. Changing or clearing the address disables existing opt-ins and
closes unsent jobs for the prior recipient. A send already in flight may complete
at the original address.

During an upgrade, Leadform can resume opted-in forms at their original address
when the prior authorized `LEADFORM_ALERT_TO` is present in the trusted runtime
environment. It adopts that address once and only associates it with unchanged
workspace settings. This value is recipient data from the former configuration.
The runtime sends exclusively through the native SES binding. If the previous
authorized address cannot be recovered, Leadform preserves the opt-in as pending
and the owner confirms the current workspace mailbox before each affected form
resumes. Previous delivery receipts do not authorize a recipient. Accepted
legacy history is preserved and outstanding legacy jobs are closed.

Public forms accept up to 100 new responses per form and 300 per workspace
in each UTC clock hour. When Neander supplies a trusted client IP, each source
can submit up to 25 new responses across the workspace per hour. Requests without
a trusted address use the shared limits. Answers are limited to 16 KiB each and
64 KiB for the stored JSON response. Replaying a saved submission uses no
additional budget.

Up to 20 new email alerts per workspace can be queued in each UTC clock hour.
Each trusted source can queue up to five of those alerts across all forms.
Each alert contains a private Results link with no answer data. Leadform still
saves admissible responses when either alert cap is reached.
The server resumes queued work while the process is active. Definite throttles
are retried up to five times in 23 hours. A provider request with an uncertain
result is reported as unconfirmed and is not automatically retried, including
after restart. Provider acceptance and inbox delivery are distinct states.

See the [SES API contract](https://docs.aws.amazon.com/ses/latest/APIReference-V2/API_SendEmail.html).

## User interface

Design path: **existing design** (Clone Lab user-interface-framework skill).
Leadform is a Node.js/Express app with a hand-written browser client and
`public/style.css`; it is not on the shadcn foundation and records no UI
framework. Its main job is building forms and reviewing responses. Keep its
current look, tokens and native controls unless a migration is requested.

Quality rules applied to this design:

- Text meets WCAG AA contrast; focus rings use the primary color (`#5366d8`).
- App page titles are 24px; no text is under 12px; labels use sentence case.
- Below 600px every control has a 44 by 44px touch area.
- Every respondent step has one `h1` (the form title, visually hidden after
  the first question).
- Respondent pages keep their branded, larger form type; owners set those
  colors per form.

Migrating to stock shadcn/ui would mean adopting React and the shadcn
foundation; treat that as a separate migration, not a polish change.
