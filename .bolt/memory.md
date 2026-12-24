# Project memory

## Product intent & audience

- The app is a bonds/balances management tool (Arabic-language; mentions of "السندات" and "الأرصدة") that the user wants to make available worldwide as a public website.
- Audience: the owner plus employees/authorized users who log in; user goal is global reach via deployment.
- App is already a full React web app; user request was about publishing rather than restructuring.

## Brand personality & voice

- Assistant communicates with the user in Arabic (Modern Standard Arabic, clear step-by-step explanations).
- Product UI context suggests an Arabic-facing business/finance tool.

## Visual design & UX direction

- Built with Vite + React, Tailwind CSS, lucide-react icons, `@/` path alias (per `.bolt/prompt`).
- Includes a login screen gating access to sensitive data (bonds, balances).
- Security/auth: login flow exists and must remain in place for public deployment; keep credentials in secure storage only — never commit or display actual passwords, tokens, or recovery codes (including demo values).

## Decisions, constraints & rationale

- Deployment path chosen: Bolt Publish (public on `bolt.host`), with option for private publishing via invites if employee-only access is desired.
- Default publish is public and indexable by search engines; private mode restricts access to invited users.
- Bolt runs an automatic security scan on publish; any warnings should be surfaced to the assistant for remediation.
- Hosting is subject to plan usage quotas; exceeding them takes the site offline until the next cycle.
- Custom domain mapping is possible with a paid plan (e.g., `dablak.yourcompany.com`), suggesting a project/company name around "dablak".

## Open questions & assumptions

- Assumed: login/auth currently protects all sensitive data; not yet verified for server-side enforcement once public.
- Unresolved: whether the user wants public (searchable) or private (invite-only) publishing.
- Unresolved: whether a custom domain will be used.
- Unresolved: results of the publish-time security scan, if any.