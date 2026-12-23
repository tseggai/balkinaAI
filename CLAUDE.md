## Non-Negotiable Build Rule
BEFORE committing ANY code, ALWAYS run `npm run build` from the repo root and fix ALL errors until the build passes. Never commit code that fails to build. This is the most important rule in this file.

If a build error occurs:
1. Read the full error message
2. Fix the root cause (not just the symptom)
3. Run `npm run build` again
4. Repeat until zero errors
5. Only then commit and push

Never use Vercel as your test environment. The build must pass locally before any push.

# BALKINA AI — Claude Code Instructions

## Project Overview
Balkina AI is an AI-powered appointment booking marketplace hosted at balkina.ai. Single unified platform — all customer discovery and booking happens through an AI chatbot. Tenants have a robust management panel but customers never visit individual tenant pages. Mobile-first (React Native + Expo). Full blueprint in /docs/BLUEPRINT.md.

## Stack
- Mobile: React Native + Expo (Expo Router for navigation)
- Web (Tenant Panel): Next.js 14 + App Router on Vercel
- Admin: Next.js 14 on Vercel
- API: Node.js Express, deployed as Vercel serverless functions in /apps/api
- DB: Supabase (PostgreSQL). ALL queries use Supabase client. NEVER raw SQL in app code.
- AI: OpenAI GPT-4o-mini with function calling for the customer chatbot (cost-optimized). Claude integration exists in /packages/ai as a premium option for future use.
- Payments: Stripe. Two flows: (1) Tenant subscriptions via Stripe Billing, (2) Customer appointment payments via Stripe Connect.
- Email: Resend. Templates in /packages/email-templates.
- SMS: Twilio. Used for booking confirmations, reminders, and OTP.
- Push: Expo Push Notifications. Used for AI memory triggers.
- Maps: Google Maps API. Used for geo-search and location autocomplete.

## Repo Structure
```
/apps/web          — Next.js 14 tenant management panel
/apps/admin        — Next.js 14 platform admin panel
/apps/mobile       — React Native + Expo customer chatbot app
/packages/api      — Express API routes (Vercel serverless functions)
/packages/db       — Supabase client, migrations, type generation
/packages/ai       — AI integration (Claude premium option), tool definitions, memory engine
/packages/shared   — Types, utils, constants shared across all apps
/packages/billing  — Stripe subscription and Connect payment logic
/packages/notifications — Resend email + Twilio SMS + Expo push
/packages/config   — Zod-validated environment variables
/docs              — Feature specs and architecture docs
```

## REST-First Pattern
The mobile app uses **REST endpoints for all deterministic flows** (staff availability, time slots, booking creation) and reserves the AI chat for conversational discovery only. This avoids unnecessary token usage.

- `/api/booking/staff-availability` — Mobile calls this REST endpoint directly for staff list + time slots (NOT the AI chat's `check_availability` tool)
- `/api/booking/create` — Direct REST call for booking creation
- AI chat tools (`check_availability`, `get_staff`, `create_booking`) are only used when the customer is interacting through the chat interface

**Rule**: If a flow is deterministic (fixed inputs → fixed outputs), use a REST endpoint. Only use AI where natural language understanding or conversational context is needed.

## Code Standards
- TypeScript everywhere. Strict mode ON. Zero type errors tolerated.
- Zod for all input validation at API boundaries.
- Never expose service role key client-side. Only anon key in mobile/web apps.
- All DB operations respect Supabase RLS. Never bypass with service role except in secure server-side API routes.
- API routes always validate auth via supabase.auth.getUser() before any data operation.
- Use TanStack Query (react-query) for all data fetching in web and mobile.
- Shared types live in /packages/shared/types. Import from there, never redefine elsewhere.
- Environment variables validated with Zod in /packages/config/env.ts on startup. App fails fast if any required var is missing.

## Environment Variables
All env vars are in Vercel. Locally they live in .env.local (never committed to git).
NEXT_PUBLIC_ prefix required for any var used client-side.
Key vars: NEXT_PUBLIC_SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY, DATABASE_URL, STRIPE_SECRET_KEY, STRIPE_PUBLISHABLE_KEY, STRIPE_WEBHOOK_SECRET, STRIPE_PRICE_ID_STARTER, STRIPE_PRICE_ID_PRO, STRIPE_PRICE_ID_ENTERPRISE, STRIPE_CONNECT_CLIENT_ID, RESEND_API_KEY, RESEND_FROM_EMAIL, TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_PHONE_NUMBER, GOOGLE_MAPS_API_KEY, NEXT_PUBLIC_GOOGLE_MAPS_API_KEY, EXPO_PROJECT_ID, ANTHROPIC_API_KEY, NEXTAUTH_SECRET, NEXTAUTH_URL

## File Structure Rules
- One component per file. No exceptions.
- Screen components in /screens/, reusable UI components in /components/.
- API routes follow REST conventions: GET /services, POST /appointments, PATCH /appointments/:id, DELETE /appointments/:id.
- DB migrations in /packages/db/migrations/, named sequentially: 001_initial_schema.sql, 002_add_deposits.sql, etc.
- Never import from /apps/* in /packages/* — packages must be self-contained.

## Database Tables (Supabase/PostgreSQL)
All tables require RLS enabled. Tenant data always filtered by tenant_id.
- tenants — id, name, stripe_customer_id, stripe_account_id, subscription_plan_id, status, created_at
- tenant_locations — id, tenant_id, name, address, lat, lng, timezone
- staff — id, tenant_id, name, email, phone, availability_schedule (jsonb)
- categories — id, parent_id, name, slug, icon_url, display_order (global taxonomy, admin-managed)
- services — id, tenant_id, category_id, name, duration_minutes, price, deposit_enabled, deposit_type, deposit_amount
- service_extras — id, service_id, name, price, duration_minutes
- appointments — id, customer_id, tenant_id, service_id, staff_id, location_id, start_time, end_time, status, total_price, deposit_paid, deposit_amount_paid, balance_due, stripe_payment_intent_id
- customers — id (auth.users), display_name, phone, email, push_token, location_sharing_enabled
- customer_behavior_profiles — id, customer_id, tenant_id, service_id, avg_interval_days, last_booking_date, predicted_next_date
- coupons — id, tenant_id, code, discount_type, discount_value, expires_at, usage_count, usage_limit
- reviews — id, appointment_id, customer_id, tenant_id, staff_id, rating, comment, created_at
- subscription_plans — id, name, price_monthly, stripe_price_id, max_staff, max_locations, features (jsonb)
- ai_nudge_log — id, customer_id, tenant_id, trigger_type, sent_at, opened_at, converted_at
- stripe_webhook_events — id, stripe_event_id, processed_at (for idempotency)

## AI Chatbot Rules
- **Production model: OpenAI GPT-4o-mini** via `/apps/web/src/app/api/chat/route.ts` with function calling.
- Cost analysis (100 tenants, 30 bookings/day): GPT-4o-mini ~$440/mo vs GPT-4o ~$7,330/mo vs Claude Haiku ~$2,430/mo vs Claude Sonnet ~$9,120/mo. GPT-4o-mini is the only viable option at $10/tenant pricing.
- `/packages/ai/` contains a Claude API integration (claude-sonnet-4-6) preserved as a premium tier option for future use. It is NOT the active chat backend.
- Tool definitions live inline in the chat route (OpenAI function calling format). The `/packages/ai/tools/` definitions are Claude-format equivalents.
- System prompt built in the chat route — injects customer profile, location, past bookings, behavior patterns.
- NEVER execute create_booking or process_payment tools without an explicit user confirmation message in the conversation immediately prior.
- Always show price and deposit amount before any payment tool call.
- Stream all responses. Never wait for full completion before rendering.

## Feature Flags

### payments_enabled (per-tenant)
- **Column**: `tenants.payments_enabled` (BOOLEAN, default false) — Migration 025.
- **Purpose**: Gates deposits, Stripe Connect payments, and checkout for regions where Stripe is not available.
- **When false**:
  - Deposit calculation is skipped in chat (`tool-handlers.ts`) and REST (`/api/booking/create`) booking flows.
  - "Enable Deposit" toggle is hidden in the service form (`service-form.tsx`).
  - Chat system prompt tells the AI not to mention deposits or online payments.
  - Bookings are created with `deposit_amount_paid: null`, `balance_due: null`.
- **When true**: Full deposit + Stripe payment flow activates. No code changes needed.
- **How to toggle**:
  ```sql
  -- Enable payments for a tenant
  UPDATE tenants SET payments_enabled = true WHERE id = '<tenant-id>';
  -- Disable payments for a tenant
  UPDATE tenants SET payments_enabled = false WHERE id = '<tenant-id>';
  -- Check current state
  SELECT id, name, payments_enabled FROM tenants;
  ```
- **Files involved**: `tool-handlers.ts`, `booking/create/route.ts`, `chat/route.ts`, `service-form.tsx`, `services/page.tsx`, `packages/shared/src/types/index.ts`.

## Stripe Native Payments (Mobile)

### Current Setup
The mobile app uses `@stripe/stripe-react-native` for native in-app deposit payments via PaymentSheet (Apple Pay, Google Pay, card entry). However, this SDK requires **native modules** that are NOT available in Expo Go.

### Expo Go Compatibility Wrapper
All Stripe imports go through `apps/mobile/lib/stripe.tsx` — a safe wrapper that:
- Tries to load the real `@stripe/stripe-react-native` at runtime
- If native modules are missing (Expo Go), falls back to no-op stubs that show an alert: "Stripe payments require a development build"
- Exports `SafeStripeProvider` (used in `_layout.tsx`) and `useStripe()` (used in `index.tsx`, `bookings.tsx`, `useDepositPayment.ts`)

**NEVER import directly from `@stripe/stripe-react-native` in component files.** Always import from `@/lib/stripe`.

### When Ready to Test Actual Payments
1. **Use a development build**, not Expo Go:
   ```bash
   # iOS
   npx expo run:ios
   # Android
   npx expo run:android
   # Or use EAS Build
   eas build --profile development --platform ios
   ```
2. **Ensure `EXPO_PUBLIC_STRIPE_PUBLISHABLE_KEY`** is set in `apps/mobile/.env`
3. **Ensure the Stripe plugin** is in `app.json` under `plugins` (it already is):
   ```json
   ["@stripe/stripe-react-native", { "merchantIdentifier": "merchant.com.tseggaid.balkinaai", "enableGooglePay": true }]
   ```
4. **Version compatibility**: Expo 54 expects `@stripe/stripe-react-native@0.50.3`. If you see warnings, run:
   ```bash
   npx expo install @stripe/stripe-react-native
   ```
   This will install the Expo-compatible version.
5. **Apple Pay** requires the merchant ID (`merchant.com.tseggaid.balkinaai`) to be configured in your Apple Developer account and Stripe dashboard.

### Payment Flows (3 scenarios)
- **Auto-confirmed + deposit**: Chat summary card shows "Pay deposit to confirm booking" -> PaymentSheet -> confirmation screen
- **Request + pre-auth (Scenario 1)**: PaymentSheet authorizes funds (manual capture) -> request sent -> staff approves -> funds captured automatically
- **Request + post-approval (Scenario 2)**: Normal request -> staff approves -> push notification `deposit_payment_required` -> customer taps -> navigates to Bookings -> in-app PaymentSheet

### Files involved
- `apps/mobile/lib/stripe.tsx` — Safe wrapper (SafeStripeProvider, useStripe)
- `apps/mobile/lib/useDepositPayment.ts` — Reusable payment hook
- `apps/mobile/app/_layout.tsx` — SafeStripeProvider at root
- `apps/mobile/app/(app)/index.tsx` — Chat flow PaymentSheet integration
- `apps/mobile/app/(app)/bookings.tsx` — Bookings screen Pay Deposit button + notification deep-link
- `apps/mobile/app/(app)/_layout.tsx` — `deposit_payment_required` notification deep-link handler
- `apps/web/src/app/api/payments/create-deposit/route.ts` — Creates/retrieves PaymentIntent
- `apps/web/src/app/api/booking/create/route.ts` — Returns `payment_client_secret`, uses `capture_method: 'manual'` for requests
- `apps/web/src/app/api/chat/tool-handlers.ts` — Chat booking flow PaymentIntent creation
- `apps/web/src/app/api/staff/appointments/[id]/status/route.ts` — Captures held funds or sends deposit notification on approval
- `apps/web/src/app/api/webhooks/stripe/route.ts` — Handles `payment_intent.succeeded` and `payment_intent.amount_capturable_updated`

## Stripe Rules (/packages/billing)
- Webhook handler: /packages/api/routes/webhooks/stripe.ts
- Always verify webhook signature with stripe.webhooks.constructEvent() before processing.
- Check stripe_webhook_events table before processing any event — skip if already processed (idempotency).
- Tenant subscription logic in /packages/billing/subscriptions.ts
- Customer payment logic in /packages/billing/appointments.ts
- Deposit flow: create PaymentIntent for deposit_amount only, transfer_data to tenant stripe_account_id minus commission.

## Testing Requirements
- Testing deferred to post-launch. Will implement in phases:
  - Phase 1: Unit tests for utility functions in /packages/shared/utils
  - Phase 2: Integration tests for API routes using supertest
  - Phase 3: E2E tests for critical flows using Playwright
- Manual testing is acceptable during development and test mode.

## Git Workflow
- Branch naming: feature/feature-name, fix/bug-description, chore/task-name
- Commit messages: feat: description | fix: description | chore: description
- Commit directly to main for all bug fixes. Only create feature branches for full phase builds (feat/phase-X-name).
- PR must include: what changed, how tested, screenshots for any UI changes.
- .env.local is gitignored. Never commit any credentials.

## Product Vision

Balkina AI is NOT a marketplace browser. It is a conversational booking platform.

**Customer experience**: One chat interface. Users ask, AI finds businesses, checks availability, books appointments, sends reminders. No browsing, no tenant pages, no category filtering UI. Everything surfaces as rich cards within the chat conversation.

**Tenant experience**: Professional booking management dashboard rivaling Booknetic/Calendly. Full service configuration (images, colors, deposits, buffer times, extras, booking limits), staff management with schedules, location management, appointment management, customer CRM, coupon system, analytics.

**Core differentiator**: The AI chatbot that handles the entire customer journey through natural language.

## Database Tables — New (Migration 006)
- service_staff — id, service_id, staff_id (junction table for which staff can perform which services)
- service_special_days — id, service_id, date, start_time, end_time, is_day_off, breaks (jsonb)
- services extended columns: image_url, color, description, buffer_time_before, buffer_time_after, custom_duration, is_recurring, capacity, hide_price, hide_duration, visibility, min_booking_lead_time, max_booking_days_ahead, min_extras, max_extras, booking_limit_per_customer, booking_limit_per_customer_interval, booking_limit_per_slot, booking_limit_per_slot_interval, category_name, timesheet (jsonb)
- staff extended columns: image_url, status

## Mobile App Structure (Conversational-First)
```
apps/mobile/app/
├── _layout.tsx        — Root layout, auth state listener, redirects
├── (auth)/            — Login, register screens
│   ├── _layout.tsx
│   ├── welcome.tsx
│   ├── email-login.tsx
│   ├── phone-login.tsx
│   ├── verify-otp.tsx
│   └── profile-setup.tsx
└── (app)/             — Main app (chat-first)
    ├── _layout.tsx    — Bottom tabs: Chat | Bookings | Profile
    ├── index.tsx      — CHAT SCREEN (this is home, not a list)
    ├── bookings.tsx   — Upcoming/past appointments
    └── profile.tsx    — User profile and settings
```

## Chat API — Tenant Discovery
The /api/chat endpoint accepts tenantId as OPTIONAL. When no tenantId is provided:
- AI acts as a general booking assistant
- Uses find_businesses tool to search for matching tenants
- Once user picks a business, proceeds with normal booking flow

## Deployment
- **Marketing site (apps/marketing)**: Serves the root domain **balkina.ai** (separate Vercel project, root directory `apps/marketing`). Public pages: landing, pricing, `/b/<business>` web booking, `/p/` property portals (custom domains), `/deck` pitch deck.
- **Tenant Panel (apps/web)**: Deployed to Vercel as `balkina-ai` project. Live at **app.balkina.ai** (also balkina-ai.vercel.app).
- **Deck CMS**: `/deck` (white-label) and `/tenant-deck` are rendered server-side from the `deck_slides` table (Migration 064; deck, position, template, content jsonb). Templates + render fns + field schemas live in `apps/marketing/src/lib/deck/`. PowerPoint-style editors at `/deck/admin` and `/tenant-deck/admin` (slide list, add/reorder/duplicate/delete, live preview, click-to-upload image wells into the `deck-assets` storage bucket). All writes are gated by the `DECK_UPLOAD_KEY` env var (marketing Vercel project) via the `x-deck-key` header; media URLs are stored in `content.media`. Do NOT recreate static `public/deck.html` / `public/tenant-deck.html` — they would shadow the dynamic routes.
- **Admin Panel (apps/admin)**: Deployed to Vercel as a separate project, root directory `apps/admin`. Env vars: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `GOOGLE_MAPS_API_KEY`, `OPENAI_API_KEY` (enricher LLM extraction), `GROWTH_CRON_SECRET`, `RESEND_API_KEY`/`RESEND_FROM_EMAIL`.
- **Marketing env (`balkina-ai-marketing`)**: `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY`, `ANTHROPIC_API_KEY` (deck translation), `DECK_UPLOAD_KEY`, `RESEND_API_KEY`/`RESEND_FROM_EMAIL` (claim welcome email), `NEXT_PUBLIC_SUPPORT_WHATSAPP` (claim-page WhatsApp button; hidden when unset).
- **Tenant panel onboarding**: `apps/web/src/components/getting-started.tsx` renders a "Getting started" card + 5-step guide on `/dashboard` (progress in localStorage per tenant) and the sidebar help links (WhatsApp support + app). Reads `NEXT_PUBLIC_SUPPORT_WHATSAPP` in the `balkina-ai` project (same value as marketing; links hidden when unset).
- **Claim funnel**: `/claim/[token]` (Serbian-first, EN toggle) → `POST /api/claim` (one-tap, passwordless; returns a single-use sign-in URL consumed by `app.balkina.ai/auth/callback?token_hash=…`) → share screen → `POST /api/claim/login` mints fresh sign-in links for 24h. Funnel events (`claim_*`) go to `growth_events` via `POST /api/claim/event`.

## Growth Engine (Migration 068) — Marketing & Sales Automation
Plan: `docs/GTM_GROWTH_PLAN.md`. Routines and endpoints: `docs/growth/ROUTINES.md`.
- Tables (service-role only): `growth_search_targets` (vertical × city matrix), `growth_prospects`, `growth_contacts`, `growth_sequences`, `growth_enrollments`, `growth_events`, `growth_ad_metrics`. Types in `/packages/shared/src/types/growth.ts`.
- Admin UI: `/dashboard/prospects` is the hub (nav item "Prospects"): funnel strip, stage tabs, filters, bulk actions. "Generate prospects" modal picks countries → cities → business types (catalogue in `/packages/shared/src/constants/growth.ts`), upserts search targets via `POST /api/admin/growth/generate`, then runs the prospector and enricher in chunks from the client. `/dashboard/growth` redirects here.
- Prospector: `apps/admin/src/lib/growth/` — Google **Places API (New)** Text Search (`places.ts`), ICP scoring (`score.ts`), batch runner (`prospector.ts`). Unattended entry point `POST /api/growth/cron/prospect` guarded by `GROWTH_CRON_SECRET` (or Vercel `CRON_SECRET`); admin cron in `apps/admin/vercel.json`.
- Enricher: `apps/admin/src/lib/growth/enricher.ts` — fetches website + contact page, extracts emails/phones/socials/booking widget deterministically, optional `gpt-4o-mini` extraction of services/prices/hours/owner when `OPENAI_API_KEY` is set (REST call, no SDK). Writes `growth_prospects.enrichment` (`GrowthEnrichment` type), creates `growth_contacts`, stage new → enriched. Cron: `POST /api/growth/cron/enrich`.
- Targets bulk toggle: `PATCH /api/admin/growth/targets/bulk` with `{ enabled, countries?, cities?, verticals? }` (AND-combined; empty = all).
- Pre-provisioner (Migration 069): `apps/admin/src/lib/growth/preprovision.ts` builds an **unclaimed tenant** (`tenants.status='unclaimed'`, `user_id` null, slug, category link, location with Places coordinates, owner staff with no user, services from enrichment or vertical defaults with `hide_price`) and issues `growth_prospects.claim_token` (30 days). Claim flow on the marketing site: `/claim/[token]` + `POST /api/claim` creates the owner login, links tenant + staff, sets status active, stage → claimed. Unclaimed tenants never appear to customers because discovery and `/b/<slug>` filter `status='active'`.
- Segments: `tenant` (SMB funnel) and `property` (white-label funnel). Never lower a prospect's `stage` from an automated job; only refresh public facts.
- **CRM (Migration 070)**: `growth_events` is the single activity log (claim-page events from marketing + manual `sent`/`replied`/`note`/`call` from admin). A DB trigger (`growth_events_apply`) keeps `growth_prospects` in sync: `touches`, `page_views`, `page_viewed_at`, `page_seconds`, `demo_completed_at`, `last_activity_*`, `last_contacted_at`, and forward-only stage moves (`sent`→contacted, `claim_page_view`→viewed, demo/activate→engaged, `replied`→replied, `claimed`→claimed). Stages `viewed` and `engaged` sit between contacted and replied. `next_follow_up_at` drives the "Due today" queue. Admin: `GET/POST /api/admin/growth/prospects/[id]/activity`; `apps/admin/src/components/prospect-crm.tsx` (composer + timeline); templates and link tagging in `apps/admin/src/lib/growth/outreach.ts`. Claim links carry `?c=wa|ig|em` for channel attribution; the claim page sends `claim_page_leave` with visible seconds.
- **Instagram publisher (Migrations 071–072)**: `apps/admin/src/lib/ig/plan.ts` holds the 40-post plan (feed square + matching story, SR/EN captions, hashtag rotation; posting order only). **Schedule lives in the DB**: `ig_settings` (single row: `start_date`, `post_time`, `days` ISO weekdays, `timezone`, `paused`, `cron_secret`) gives the cadence — rows fill the chosen weekdays in plan order from the first day; `ig_overrides` (`key`=`set1/09-photo-barber`, `scheduled_at`, `enabled`, `kinds`) adjusts single rows. `lib/ig/schedule.ts` computes the effective time per row (`zonedToUtc`, `planDates`, `effectiveSchedule`); `lib/ig/runner.ts` has `planState` (settings + overrides + log merged) and `dueRows` (time passed, ≤36h grace, retries every 2h up to 3 attempts, max 3 rows per run). `lib/ig/publish.ts` wraps the Meta Content Publishing API on graph.instagram.com (Instagram Login: every call hits the `me` node; `META_IG_LOGIN=facebook` + `META_IG_USER_ID` for the legacy host). **Trigger**: pg_cron job `ig-publisher` (`*/15 * * * *`, created in Migration 072) POSTs `https://admin.balkina.ai/api/growth/cron/instagram` with `Bearer <ig_settings.cron_secret>` via pg_net; the daily Vercel cron in `apps/admin/vercel.json` is a fallback. The endpoint accepts `GROWTH_CRON_SECRET`, `CRON_SECRET` or the DB secret; `?dry=1` lists what is due, `?row=set1/09-photo-barber&only=feed` forces one row. Idempotent via `ig_publish_log` (`attempts`, `attempted_at`). **Token (Migration 077)**: stored in `ig_settings` (`access_token`, `token_expires_at`, `token_updated_at`, `ig_username`, `ig_user_id`) via `POST/PUT/DELETE /api/admin/ig/token` (connect = validate with `igAccountInfo` + store; refresh = `refreshLongLivedToken` → `graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token`; disconnect). `resolveIgCredentials(supabase)` in `lib/ig/publish.ts` returns the DB token first, env `META_IG_ACCESS_TOKEN` as fallback; `igConfig(supabase)` / `checkAccount(supabase)` are async. The cron refreshes the DB token when it expires within 10 days (`maybeRefreshToken`, token must be ≥24 h old). Env (admin project): `META_IG_ACCESS_TOKEN` (fallback only; 60-day token from the Meta app dashboard → Instagram API → "API setup with Instagram login" → Generate token; permissions `instagram_business_basic` + `instagram_business_content_publish`), optional `IG_ASSET_BASE` (default `https://balkina.ai/ig`), `IG_LANG` (default `sr`); `IG_PLAN_START` is only a fallback when `ig_settings.start_date` is null. Images are JPEGs committed under `apps/marketing/public/ig/set{1,2}/{sq,st}/sr/` (Instagram only accepts JPEG by URL); source renders in scratchpad `ig/build3.cjs`. **Admin UI** `/dashboard/instagram` (nav "Instagram"): a **connections strip** (`components/instagram-card.tsx`: status dot, @username, token expiry, Test / Refresh / Replace / Disconnect; `components/canva-card.tsx`: status, N of 24 templates, Templates dialog listing the 12 categories with per-format Test render shown as a carousel via `components/carousel.tsx`, Sync, Disconnect), read-only overview tiles (status, published, next up), schedule card (first day, time, timezone, weekday chips, pause), 40-row table with effective time (click → per-row modal: custom datetime, skip, feed/story), row selection + bulk bar (shift days, set time, skip/enable, kinds, back to plan), Post now / Feed only / Story only / Reset, all confirmations and results as centred in-app dialogs (`components/modal.tsx`, `confirm-dialog.tsx`, `ig-row-modal.tsx`, `ig-settings-card.tsx`). Routes: `GET /api/admin/ig`, `PUT /api/admin/ig/settings`, `POST /api/admin/ig/overrides` (`keys` + one of `set`/`shift_days`/`time`/`clear`), `POST /api/admin/ig/{check,publish,reset}` (requireAdmin, Zod).
- **Canva studio (Migration 073)**: `apps/admin/src/lib/canva/client.ts` — Connect API OAuth with PKCE (`/api/admin/canva/connect` → Canva → `/api/admin/canva/callback`, state+verifier in a 10-min httpOnly cookie), tokens in `canva_connection` (single row; refresh tokens rotate, `accessToken()` refreshes and persists), brand templates (`listBrandTemplates`, `getDataset`), `uploadAssetFromUrl` (public URL → Canva asset), `autofill` (brand template + `{field:{type:'text',text}|{type:'image',asset_id}}`), `exportJpg`, `storeRender` → public bucket `ig-renders`, and `renderTemplate()` that chains them. Registry `ig_templates` (brand_template_id, title, layout, format sq|st, fields jsonb from the dataset): `POST /api/admin/canva/templates/sync` imports brand templates titled `IG · NN word · square|story` (number optional; the word is a **category key** from `apps/admin/src/lib/ig/categories.ts` — health, beauty, fitness, home, professional, education, pets, auto, events, food, rentals, hospitality — one template pair per top-level business category, decided 2026-10-27 instead of shape layouts; legacy shape words still sync); `POST /api/admin/canva/templates/test` renders sample copy + `https://balkina.ai/ig/photos/*.jpg`. `GET /api/admin/canva/status`, `POST /api/admin/canva/disconnect`. UI: `components/canva-card.tsx` on `/dashboard/instagram` (Connect, Sync, per-template Test render with preview). Env (admin project): `CANVA_CLIENT_ID`, `CANVA_CLIENT_SECRET`, optional `CANVA_REDIRECT_URI` (default `https://admin.balkina.ai/api/admin/canva/callback`); the Canva integration must list the scopes in `CANVA_SCOPES` and that redirect URL; the Canva account needs MFA. Template field spec: scratchpad `ig/canva-kit/CANVA-TEMPLATE-SPEC.md` (common fields eyebrow/headline/subline/photo/url; steps adds step1..3_title/_text, cta adds button, stat adds big). Templates are built in Canva with **Apps → Bulk Create** data fields connected to the elements (photo must sit in a Frame), then **Share → Publish as Brand Template** named `IG · NN layout · square|story`. First live template: `IG · 01 card · square` (synced + test-rendered 2026-10-26).
- **Studio (Migrations 074–075)**: `/dashboard/instagram/studio` (button "+ New post (Studio)" on the Instagram page). Posts are **bilingual by default**: `ig_posts.langs` (default `{sr,en}`), `lang` = primary (first carousel slide / first story), `renders` + `designs` jsonb `{ sq: {sr,en}, st: {sr,en} }` (`render_sq_url`/`render_st_url` mirror the primary language for thumbnails). **Feed = 2-slide carousel** (`publishCarousel` in `lib/ig/publish.ts`: item containers with `is_carousel_item`, then a `CAROUSEL` container with `children`), **stories = one per language** (`story_media_id`, `story2_media_id`); the API has no story carousels. **Each Canva render is one request** (`PATCH { action: 'render', format, lang }`, ≈20–40 s; Vercel caps a request at 60 s on this plan); the browser drives the steps (`renderSteps` in the page): the first render runs alone and caches the photo's Canva asset on the row (`canva_asset_id` / `canva_asset_photo`, Migration 076, reused by the other renders; a new photo drops it), the rest run **two at a time**, and every render is merged atomically by the `ig_posts_set_render` SQL function (no read-modify-write of the `renders` jsonb). Flow (preview-first UI, 2026-10-29): the page shows the category template (`ig_templates` thumbnail / last test render, `previewSq`/`previewSt` from `GET /api/admin/studio`) as a feed carousel + stories until the first Generate. Audience (`VERTICALS` in `lib/ig/categories.ts`, each with a `category` and `photo` words; the template defaults to the audience's category, "Auto" in the UI, overridable) + tone (`TONES`) + languages + feed/story + optional brief → **Generate** = `POST /api/admin/studio/copy` (GPT-4o-mini via REST, strict JSON, always both languages, image fields limited to what the layout's templates need **minus the eyebrow, which is set deterministically to the category name in each language via `eyebrowFor`**, caption with `studioHashtags`) → `POST /api/admin/studio/posts` (draft; `photo_url` optional → `pickPhoto` by the audience's words) → render steps. **Editable preview (2026-10-29)**: Generate renders a **text-free base** per format (`PATCH { action: 'render', format, lang: 'base' }` → `renderOne` fills every text field with a single space; stored as `renders[format].base`, kept by `clearRenders` unless the photo changes) and `components/post-preview.tsx` lays the copy over it in Quicksand (`.font-quicksand`, Google Fonts import in globals.css) at the boxes in `lib/ig/overlay.ts` (per category, square + story, fractions of the image, **measured from the published brand-template thumbnails** on 2026-10-29 with a Playwright pixel probe; `TYPE` holds the Canva type scale: square headline 50 pt bold / subline 30 pt semibold, story 55 pt / 37 pt, eyebrow 20 pt / 31 pt, 1 Canva pt = 1.333 px at 1080 px, line pitch ≈ 1.09 em square / 1.0 em story headline; re-measure when a template moves — the sample copy in the thumbnails has manual line breaks, so box widths are estimates for the narrow columns). The base render keeps `url` = `balkina.ai` so the URL stays visible in the draft preview. **Progress (2026-10-30)**: no page-level banner; `Progress.formats` names the images a step works on and `PostPreview` draws a `components/progress-ring.tsx` ring + label over them, the ring card carries "Stop after this step" during renders, a compact pill (ring · title · n/total · Stop) sits next to "Generate batch" only while a batch runs (no status text in the Preview header), and on phones `focusPreview()` scrolls the preview section into view when work starts and again when the copy lands. Template previews before the first Generate prefer the published Canva thumbnail; signed thumbnail links are refreshed by `lib/canva/thumbnails.ts` (`refreshThumbnails`, used by `/api/admin/canva/status` and `/api/admin/studio`). Lines are `contentEditable` (Enter commits, Escape reverts), hover shows **Rewrite** = `POST …/copy` with `only: [field]` + `current`; the photo gets Shuffle / Change… on hover (`swapPhoto` = `rerender` with the new photo + new base). **Render** = `rerender` (stores copy/photo) + the language render steps; `draft` = dirty or not rendered. Brief chips are multi-select (languages SR/EN with a "first" select; post feed/story), at least one each. Photo library = `listPhotos` (uploads in `ig-renders/photos/` + stock `https://balkina.ai/ig/photos/*`, 34 seeded; `POST /api/admin/studio/upload`) → `PATCH …/posts/[id]` `action` = `write` (copy for the row's own params) | `render` | `rerender` (store copy/photo, forget renders) | `update` | `schedule` | `unschedule` | `cancel` | `publish`; `DELETE` for unpublished. **Batch**: `POST /api/admin/studio/batch` creates N drafts rotating through chosen audiences/tones (template = the audience's category when synced, else the optional `layouts` list, else any synced), picks a library photo by the audience's photo words (`pickPhoto`) and assigns slots from `batchSlots` (cadence: first day, time, weekdays, timezone, posts per day + gap; slots taken by scheduled posts are skipped) — the browser then runs write → renders → schedule per post (`finish` in the page; "Finish unfinished" resumes drafts missing copy/renders). **Bulk** on the post list: `POST /api/admin/studio/posts/bulk` (`shift_days`, `set_time` + `tz_offset_minutes`, `unschedule`, `cancel`, `delete`, `kinds`). `GET /api/admin/studio` returns catalogue, photo library, layouts, plan cadence defaults and the latest 120 posts. Lib: `apps/admin/src/lib/ig/studio.ts` (`generateCopy`, `pendingRenders`, `renderOne`, `clearRenders`, `publishPost`, `duePosts`, `batchSlots`, `listPhotos`, `pickPhoto`). The cron `/api/growth/cron/instagram` publishes due `ig_posts` (status scheduled, within 36h grace, 3 attempts, 2h retry) after the plan rows; `?dry=1` lists them as `duePosts`; the plan's pause switch pauses studio posts too. UI: `components/studio-post-card.tsx`, `studio-batch-modal.tsx`. **Copywriter (2026-11-16, Migration 078)**: every ad talks to the business **owner**, never to their customers. `lib/ig/audience.ts` holds (1) one `AudienceProfile` per audience (their word for the customer, what gets booked, moments of their day, trade words in Montenegrin) and (2) `OPPORTUNITIES`: the 19 Balkina capabilities worth an ad (found through AI, bookings 24/7, no phone calls, fewer no-shows, one link, free in 10 seconds, regulars come back, approval, team calendars, reviews, promo codes, loyalty, packages, add-ons, customer history, analytics, phone, table requests, event seats), each with the `claim` the headline promises, the `detail` the subline may state (nothing else may be claimed) and optional `only`/`not` category filters. A post is ONE idea: `pickOpportunity(category, recentAngles, exclude)` takes an idea not used by the latest 30 posts, else the least recently used; the key is stored in `ig_posts.angle` (returned by `POST …/copy`, sent back by the page on create / `rerender`, saved by `write`). The Studio has an **Idea** select (Auto = rotate, or force one; the option list follows the audience's category, `ideas` in `GET /api/admin/studio`). Headline = a very short promise to the owner (≤ 7 words, in the spirit of "Let clients find and book you with AI."), subline = how it works in the trade's words. **Rewrite on the headline brings a new idea**, so the subline and the caption are rewritten with it; Rewrite on the subline keeps the idea. `recentPosts` gives the headlines to avoid and the recent ideas. `copyProblems` checks each draft: character limits, **word-wrap fit** in both formats (`fieldBudget` / `wrapLines` / `fitProblems` in `lib/ig/overlay.ts`, Quicksand advance widths, 3% margin), more than 8 words in a headline, customer voice ("Book now", quoted or customer questions), filler, a subline starting with the brand, ekavian forms; any problem triggers **one repair round** (kept only if it has fewer problems). `EXAMPLES` set the bar; the model never sees the one for its own idea or audience. Model = `STUDIO_LLM_MODEL` → `GROWTH_LLM_MODEL` → `gpt-4o-mini` (OpenAI chat completions, JSON mode, `chatJson`). Adding an audience = a row in `VERTICALS` + a profile in `AUDIENCES`; adding a capability = a row in `OPPORTUNITIES` (only facts the product really has). Next: tracks (per-audience cadences) once more layouts exist.
- **Port to the creator product**: `docs/growth/CREATOR-PROSPECTS-PORT.md` is the self-contained audit + build spec (schema, adapters for YouTube/podcasts/Nostr/BTC Map, pre-provisioned creator page, claim funnel, CRM trigger, acceptance checklist) for rebuilding Admin → Prospects in the Bitcoin-creator product. Hand it to the Claude session in that repo as-is.
- Still to build, in order: WhatsApp Business API sender + sequence runner on `growth_sequences`/`growth_enrollments` (stop on reply/claim), inbound reply webhook, Resend email path, weekly reporter, unclaimed-page cleanup.
- **Hospitality on balkina.ai (2026-11-10, Phase 1 shipped)**: hospitality tenants (`business_type='hospitality'`) are now in the global discovery pool (the `.neq('business_type','hospitality')` exclusions in `chat/tool-handlers.ts` are gone). Shared helpers in `apps/web/src/lib/hospitality.ts`: `isReservationType`, `resolveOwnerStaff` (staff row whose `user_id` = `tenants.user_id`, else role owner/admin, else first active), `tableTimesForDate` (30-min times within the service `timesheet` open hours, `service_special_days` override/close, last start = close − turn time), `eventSeatings` (seatings from `service_special_days` with `seats_left = capacity − SUM(party_size)` of pending/approved/confirmed), `tenantTimezone`. `find_businesses` returns `business_type`, `service_type`, `pricing_type`, `capacity` and event `seatings` per service; `has_availability` is true for venues with table/event services even without staff hours. `check_availability` for a table/event service never touches staff hours: it returns `booking_mode: 'table'` + `open_hours` + open-hour times, or `booking_mode: 'event'` + seatings. `create_booking` / `POST /api/booking/create` require `party_size` for reservations, snap events to a seating, assign the owner staff as approver (events keep `staff_id` null), status `pending` for tables / `confirmed` for events. `GET /api/booking/staff-availability` returns the same `booking_mode` shapes for reservation services (mobile + /b use it). Owner may approve/decline any reservation (`staff/appointments/[id]/status` checks `isOwner`, skips the overlap 409 for reservations); tenant PATCH routes (`/api/appointments`, `/api/tenant/appointments`) now send approved/declined/cancelled customer notifications. Notification copy says "reservation"/"guests" when `booking_type` is table/event (`reservationData` in `booking-events.ts`, `send.ts`). System prompt (`chat/route.ts`) has HOSPITALITY rules (host vocabulary, party size, Request Reservation / Reserve Seats buttons). **Web** (`apps/marketing/src/components/booking/BookingFlow.tsx`, PR #520): `/b/<slug>` branches on `service_type` — guest stepper, open-hour times for tables (Request Reservation), seating list with seats left for events (Reserve Seats), per-person totals, reservation wording. **Mobile** (`app/(app)/index.tsx`, PR #521): tapping a table/event service asks the guest count (buttons 1–8 / typed number / "More than 8"), tables go on to the date picker + open-hour times, events list seatings as buttons; summary/confirmed cards show Guests, and the create call carries `partySize` + `bookingType`. **Verified live 2026-11-10 with Lotta Cafe** (`aec6424b-…`, slug `lotta-cafe-aec6`, location Milpitas CA / America/Los_Angeles added for the test, event `Sunday Brunch` capacity 6 with a 2026-11-22 10:00 seating): chat discovery → table request = `pending`, party 3, `staff_id` = owner staff Lotta; REST event = `confirmed`, party 2, `staff_id` null, total 20 × 2; capacity and missing-party-size errors; `/b` table + event flows driven with Playwright. Owner + customer notifications were logged (`notification_log`) but SMS failed because the Twilio account is inactive (account status 4) — infra, not code. Still open: approval from the owner's panel on a real reservation (needs the owner login), Phase 2 of the blueprint (table inventory / turn times).

## Voice input in the chat (2026-11-24, Migration 079)
Speak a request instead of typing it. Shipped in code; reaches users with the next store build (native microphone access, no over-the-air updates).
- **Flow**: mic button inside the chat input, left of the send button, in all three input bars of `apps/mobile/app/(app)/index.tsx` (landing, chat, property concierge). Tap to record, tap to stop (auto-stop at 60 s). The recording is uploaded, transcribed, and the text is **put in the input box for the user to review and send** (user decision: never auto-send). From there it is the normal chat, so booking confirmation rules are unchanged.
- **Mobile**: `components/VoiceInputButton.tsx` (renders nothing when the build has no audio module) → `components/VoiceRecorder.tsx` (expo-audio `useAudioRecorder`, mono 64 kbps m4a, permission prompt with a link to Settings, red stop pill with a timer, spinner while transcribing) → `lib/voice.ts` (`loadAudio` safe require, `transcribeRecording` upload with the Supabase session token, `MAX_VOICE_SECONDS`). Shown only to signed-in users. `expo-audio` plugin in `app.json` carries the microphone permission text.
- **Server**: `POST /api/voice/transcribe` in `apps/web` (multipart `file`, bearer token required, 4 MB cap, 40 per hour and 200 per day per user counted in `voice_usage`, audio never stored). OpenAI `audio.transcriptions` with `VOICE_TRANSCRIBE_MODEL` (default `gpt-4o-mini-transcribe`) and a prompt naming the expected languages (Montenegrin, Serbian, English) and local place names. Uses the existing `OPENAI_API_KEY` of the `balkina-ai` project.
- **Not built**: spoken replies (full voice conversation) and the web widget.
- **Release notes for the store**: the app now asks for microphone access; update the privacy answers to say audio is sent for transcription and not stored.

## Places — white label without the owner (decided 2026-11-23)
Full plan: `docs/PLACES.md`. **Built 2026-11-24 (Migration 080)**; no place is published, so customers see no change until one is published in the admin.
- **Idea**: a property is a location. Businesses inside it sign up on their own; a **place** is a geographic filter over those claimed businesses, shown in Balkina as a row ("Book anything in <place>") that opens the white-label storefront flow scoped to the place, plus a public web page. The owner is pitched second, with usage numbers, for the official layer (brand, domain, resident services, on-site placement).
- **Rules**: only claimed businesses (owner login) appear or are bookable; the place name is plain text only, with no owner logo, look-alike design, domain or app name; a "not affiliated" line on every place page; one legal check with Montenegrin counsel before the first row goes live.
- **First three places (Montenegro)**: **Porto** (Porto Montenegro, Tivat; centre 42.4354, 18.6935; 0.7 km), **Luštica** (Luštica Bay; 42.3912, 18.6679; 1.5 km), and **Portonovi** (42.4343, 18.6011; 1.0 km). Portonovi keeps its own name until the owner objects (user decision 2026-11-23: tourists know that name, not "Kumbor"); rename fallback is "Kumbor", so a place's display name must be one setting, never hard-coded in copy, images, URLs or store listings.
- **Phase 0**: plain Balkina, no place rows or names. Census each place, sign businesses through the normal tenant funnel, anchors first.
- **Density** (a business counts when `status='active'`, `user_id` set, located inside the boundary, ≥1 public service). **Level 1** (name the place, show the row): Porto 15 businesses with ≥4 dining / 2 care / 2 active; Luštica 8 with 3 / 1 / 1; Portonovi 10 with 3 / 1 / 1. **Level 2** (go to the owner): Level 1 plus, in 30 days, bookings ≥ 5 × counted businesses and at least half of them booked. Families: dining = Hospitality + Food & Nutrition; care = Beauty & Personal Care + Health & Wellness; active = Fitness & Sports + Rentals & Tours + Events & Entertainment. Thresholds are provisional until the census. The check query is in `docs/PLACES.md` §6.
- **Reminder**: a weekly scheduled task ("Balkina place density check") runs that query and reports when a place first reaches Level 1 or Level 2. Change thresholds in the doc and in the task together.
- **Baseline 2026-11-23**: Porto 3, Luštica 1, Portonovi 0.
- **Built pieces**: `places` table (Migration 080: `name` = the single display-name setting, `slug`, `refers_to`, `tagline`, `photo_url`, `lat`, `lng`, `radius_km`, `need_total/dining/care/active`, `status` draft → watching → live → official, automatic `hidden`, `stats`, `level1_at`, `level2_at`, `published_at`; three places seeded as watching; service role only). Shared logic in `packages/shared/src/places.ts` (`assignToPlaces`: each location goes to the smallest place holding it; `measurePlace`; `nextHidden`: hide below 70%, back at 100%; `suggestPlaceCandidates`; `loadClaimedBusinesses`; `loadBookings30d`; `isPlaceVisible`). Membership is never stored.
- **Customer side**: `GET /api/places?lat=&lng=` (published places within 50 km, nearest first, max six; all published when position unknown) and `GET /api/places/:slug` (place + businesses in the storefront shape + notice) in `apps/web` (`lib/places.ts`). `/api/chat` scopes to a place via `placeId` or a place named in the message (`placeNamedIn`, handles Serbian case forms), reusing `propertyTenantIds`. Mobile: `components/PlaceStrip.tsx` on the landing between the headline and the category chips (renders nothing with no published place nearby) and `components/PlaceSection.tsx` (the `PropertyStorefront` flow in Balkina colours with `onBack`, `footerNote` and the chat input scoped to the place); `activePlace` state in `app/(app)/index.tsx`. Web: `apps/marketing/src/app/places/[slug]/page.tsx`.
- **Place screen in the app (2026-12-17, first device test)**: `PlaceSection` passes `hero={{ height: 290, topInset }}` to `PropertyStorefront`. With `hero`, the photo is drawn under the status bar at the business page's height, stays fixed while the page slides over it (an opaque sheet inside the scroll content; pulling down stretches the photo), and the header keeps clear of the status bar by `topInset`; the place branch of `app/(app)/index.tsx` therefore has no `SafeAreaView`. Without `hero` the property portal keeps its own 420 pt hero that scrolls away and fades. A tap on the category bar scrolls a section to just below the sticky header AND the bar (`miniH + TABS_H + SECTION_GAP`; it used to stop under the bar, hiding the section title; fixed for portals too). The sticky header background is solid. Chat text: `cleanAIMessage` drops Markdown images and keeps a link's words, and the system prompt forbids Markdown images/links (a packages answer printed raw `![name](url)` lines).
- **Home screen (2026-12-22, user decision after the first device test)**: the standard landing in `app/(app)/index.tsx` is four elements: a small logo with one headline ("You're in <place>" + "What would you like to book?"), the place row, one big microphone, and the text box ("Or type it here…"). `components/PlaceStrip.tsx` is a focus carousel: the card in focus is big (60% of the row), the others small with the next one cut by the edge; scrolling moves the focus and the cards grow and shrink (widths and heights interpolate from the scroll offset, JS-driven; fixed sizes under Reduce Motion). **Size means focus; the place the user stands in carries a "You're here" badge** and starts in focus. One place fills the row; not inside any place the title is "Places near you"; no place nearby renders nothing. Text sits over the photo on three stacked dark shades plus a text shadow. The focused card shows what the place offers from `places.stats.categories` (written by `measurePlace`, returned as `categories` by `GET /api/places`; present after the next admin refresh or daily cron). `components/VoiceHero.tsx` = the big mic, "Tap and say what you need", an example request that rotates (`lib/voiceExamples.ts`, following the place's categories and naming the place) and "Browse categories" → `components/CategorySheet.tsx` (the old chip cloud, now a bottom sheet). The mic opens `components/VoiceSheet.tsx` → `VoiceSheetBody.tsx`: it records at once, shows a timer and example phrases, and after Done shows the transcript to edit, Re-record or **Send** (nothing is sent without that tap; a tap beside the sheet does not discard a ready message). Transcription is still record-then-transcribe (`/api/voice/transcribe`), not live. The small in-box mic remains only on the property landing, the chat and the place screen. Without voice (signed out or no audio module) the mic is hidden and the examples stand alone.
- **Home screen, second pass (2026-12-23, user's notes on the device build)**: header = vertical logo (`BalkinaLogo size="medium"`), slogan "Book in 30 seconds", headline "What would you like to book?" (the "You're in <place>" line is gone; the badge on the card says it). The focused place card takes **80%** of the row with a 9 pt corner radius. Under the mic: the lead line, two example requests as light pill buttons (static, tap fills the chat field), then "Browse categories". The landing's chat field has no rule above it, is taller and sits 10 pt higher (`landingStyles.inputBar/textInput/sendBtn`, numbers in `lib/landingField.ts`; the chat screen's field is unchanged). The tab bar is 80 pt with the icons 10 pt higher (`app/(app)/_layout.tsx`). **Voice is a full-screen overlay, not a sheet**: `components/VoiceOverlay.tsx` → `VoiceOverlayBody.tsx` over `SoftBackdrop.tsx` (`expo-blur`, guarded require; a plain veil in builds without it). The screen measures its microphone and chat field (`measureInWindow`) and the overlay draws its own mic and bottom control at exactly those frames. Listening: blue mic with a blue pulse, "LISTENING…" in small caps above the timer (only the timer dot is red), "Done" in the chat field's place and size. Transcribing: "TRANSCRIBING…", `BrandSpinner.tsx` ring around the dimmed mic, a waiting chat field in the same place. When the text arrives the overlay closes: **the transcript lands in the real chat field** (replacing an earlier transcript, appended to typed text) and the home mic reads "Tap to re-record" while the field still holds it; sending is the normal send button. `VoiceSheet*` is gone. Server: `/api/voice/transcribe` drops the hint text when the model echoes it on silence (`withoutHint`).
- **Home screen, third pass (2026-12-23, second device build)**: header = vertical logo + one headline "Book in 30 seconds" (the question line is gone). **Place cards look like the business cards inside a place** (`PlaceStrip.tsx` mirrors `PropertyStorefront`'s card: photo on top, name, small-caps line, status line; "You're here" in green or the distance; equal cards at 80% of the row, no grow-and-shrink, no text over the photo). One example request at a time in a light button, changing every ~4 s. **Examples are real**: `GET /api/places` also returns `examples` (`apps/web/src/lib/examples.ts` `bookingExamples`: businesses of the place the user stands in, else the nearest claimed ones; one public service each, standard services only when staff is assigned; "<service> at <business> tomorrow", "A table for two at <business> tonight"). No server examples → no example button. `lib/voiceExamples.ts` is gone. Categories open as a full-screen blurred overlay (`CategoryOverlay.tsx`, replaces `CategorySheet`). In the chat's packages step a package is its own tinted card (tag, price, what it includes, tick) and the button reads "Continue without a package →" / "…without add-ons →" / "Continue with <package> →". **Chat availability bug**: the model passed the business id as `location_id`, the staff-at-location filter matched nobody and the chat said "no staff" for a free slot; `realLocationId` in `tool-handlers.ts` now ignores a `location_id` that is not a row of `tenant_locations` (get_staff, check_availability, create_booking) and the location is inferred instead. **Requested time**: `check_availability` takes `preferred_time` (HH:MM); the result then carries `requested_time { time, available, staff, note }` and `available_slots` holds the slots nearest that time across all staff (the list is built staff by staff, so the first page used to be one person's morning). **Booking guard**: `chat/route.ts` refuses `create_booking` (`NOT_CONFIRMED`) unless the assistant's previous reply in the session showed a `summary_card` or a confirm / reserve / request / book button (`bookingWasProposed`); the model had booked straight from a first message.
- **Fourth pass (2026-12-23, third device build)**: splash background = the logo's blue `#5375D0` (`app.json` splash + Android adaptive icon; the app's UI blue stays `#6B7FC4`). **Lost answers**: iOS cuts the chat stream when the app leaves the foreground, but `/api/chat` runs to the end and stores its answer; the app marks a stream complete only on the `done` / `error` event, otherwise `lib/chatRecovery.ts` `recoverReply` waits for the app to be active and polls `POST /api/chat/reply` (`{ sessionId, message, sentAt }` → `done` with text + the business search data, `pending`, or `not_received`); an unsent message goes back into the input. **One action, no list**: when the final reply is a summary, a confirmation, time slots or a confirm / reserve / request button (`proposesBooking` in `apps/web/src/lib/chat-text.ts`) the server sends `tool_data` with `tool: 'none'`, so the app does not draw the business cards an earlier `find_businesses` left behind (works in older builds too). **Name not found**: a general search that matches nothing returns `no_match`, `searched_for`, `did_you_mean` (`similarlyNamed`: active claimed businesses sharing most of the query's words, prefix or one letter apart) and a `note` telling the model to say no business is called that, never that the service has no providers. **Home loading**: the app keeps the last places + examples on the device (`lib/homeCache.ts`, `deviceStore` = the chunked SecureStore adapter) and draws them at once; without a copy `PlaceStrip` and `VoiceHero` show `Skeleton.tsx` placeholders (`loading`), and the places request waits for the position (last known first, 4 s cap) so the row is not drawn twice. `CategoryOverlay` carries the logo where the home screen has it.
- **Fifth pass (2026-12-23, fourth device build) — speed and formatting**: a request took about 20 s (four model rounds, and the model typing the time-slot card as JSON, which also arrived malformed and was shown raw). Three changes. **(1) Complete requests skip the model**: `apps/web/src/lib/resolve-request.ts` `resolveRequest` recognises "service at business [day] [time] [for N]" with lookups only (one claimed business named in full, one of its public services named in full; English and Montenegrin day words; `NOT_A_BOOKING` words leave the message to the chat). `POST /api/booking/resolve` (`{ message, latitude, longitude, propertyId?, placeId? }` → `{ resolved, business, service, date, time, time_label, party_size }`) serves it; the app calls it from `sendMessage` (`lib/resolveBooking.ts`, 2.5 s cap, messages of three words or more) and `startResolvedBooking` enters the app's own REST flow at the right step (slots for the day, the guest count for a table, seatings for an event, the date picker when no day was named), so every later step is a REST call too. Tapping an example on the home screen sends it at once. **(2) The server draws the slots card**: `apps/web/src/lib/chat-cards.ts`: `check_availability` returns every free time of the day as `_slots` (kept on the server, never sent to the model), `slotsCard` builds the `staff_with_slots` card, and `cardFilter` on the reply stream replaces `[[SLOTS]]` (what the prompt now asks for) or any slots card the model still types; other cards are re-serialised, a card beyond repair is dropped. The prompt no longer asks for `get_staff` before showing times. The app's `parseCardBlocks` reads a card by its own brackets and never shows raw JSON. **(3) Recognised requests in the chat itself**: `/api/chat` runs the same `resolveRequest`; when the message names business, service and day (standard services only) it runs `find_businesses` and `check_availability` side by side before the first model call (`runTool`, stored in `chat_messages` as a normal tool round with `call_pre_…` ids) and adds a "## Recognised Request" note, so the model only writes the sentence and `[[SLOTS]]`: one model round instead of four. The discovery prompt's date step now says a day the customer named IS the confirmed date. (Moving the prompt's per-request lines to the end for provider caching was tried and reverted the same day: the model then asked to confirm "this Friday" instead of searching, 4 runs of 4. Keep `NOW` / `TODAY` next to the date rules.) Also: the typing bubble names the step ("Finding it…", "Checking the times…") from the `tool_call` events; `PlaceStrip` is the focus carousel again (focused card 80% of the row with a 128 pt photo, the others 80% of that with a 100 pt photo, bottom-aligned, flatter shadow); `CategoryOverlay` spreads the chips over the free height.
- **Admin**: `/dashboard/places` is a scalable list (2026-11-24): `place-toolbar.tsx` (one line: search, status dropdown with counts, density filter, sort + direction; the summary tiles and the page description were removed on 2026-11-25 at the user's request), `place-list-header.tsx` (sortable column titles) and `place-row.tsx` (table row from md up, compact card on phones; both share `PLACE_GRID`), 20 per page. Search, filters and sorting are pure functions in `lib/place-list.ts` (`queryPlaces`, `statusCounts`, `placeGaps`, `placeProgress`; search ignores diacritics and also matches member business names). A row opens `place-drawer.tsx`: density bars (`place-density-bar.tsx`), what is still missing for Level 1, the boundary on `place-map.tsx`, members by family, previous / next, and the actions (edit, start watching, publish, where below Level 1 needs `force`, unpublish, mark official, delete). Routes `GET/POST /api/admin/places`, `PATCH/DELETE /api/admin/places/[id]`. `refreshPlaces` (`lib/places.ts`) stores the measurements twenty at a time. Daily cron `/api/growth/cron/places` (in `apps/admin/vercel.json`) refreshes stats, the hide flag and the level stamps.
- **Place form** (`place-form-modal.tsx`): no typed coordinates and no pasted URL. `place-search.tsx` → `GET /api/admin/places/search?q=` (`lib/geo-search.ts` `findLocations`: Google Text Search with the admin `GOOGLE_MAPS_API_KEY`, Places API (New) first, legacy Places API on 403; returns centre + a first radius from the viewport, 0.5 to 5 km). `place-map.tsx` draws the circle to scale over OpenStreetMap tiles (no key, no library; the zoom follows the radius) and a click moves the centre; radius by slider or number. `place-photo-field.tsx` shrinks the image in the browser (`lib/image.ts` `downscaleImage`, 1600 px JPEG) and posts it to `POST /api/admin/places/upload`, which stores it in the public `place-photos` bucket and creates the bucket on the first upload (no migration). `places.photo_url` still holds the public URL.
- **Local preview of admin pages**: `ADMIN_PREVIEW_BYPASS=1 npx next dev -p 3111` in `apps/admin` with `NEXT_PUBLIC_SUPABASE_URL` unset (otherwise the middleware redirects to the login), then mock `/api/admin/*` in Playwright.
- **Adding a place**: manual (name, centre, radius, thresholds) in the admin; everything else is automatic. Publishing is a human click after the legal check.
- **Not built**: boundaries of another shape than a circle, owner self-serve claim of a place.

## When Stuck
- Check /docs/ for detailed module specs.
- Check /packages/shared/types before creating new types.
- Check /packages/db/rls-policies.sql for RLS policy patterns.
- Do not install new npm packages without checking if existing dependencies cover the need.
- If a Supabase query returns unexpected results, check RLS policies first.

## Property Owner (White-Label Property) Feature — Current Understanding
A **property** is a white-label operator (resort, hotel, mall, food hall) that manages many tenant businesses under one branded portal. Restaurants are a common property tenant and the motivation for the Restaurant Booking feature below.

- **Billing (property pays Balkina)**: Migrations 044/046. Tiers: **Essentials** ($299, 5 included businesses) and **Premium** ($499, 20 included), with per-business overage billed via `PROPERTY_SEAT_PRICE_ID`. Env vars live in the `balkina-ai` Vercel project: `STRIPE_PRICE_ID_PROPERTY_ESSENTIALS`, `STRIPE_PRICE_ID_PROPERTY_PREMIUM`, `STRIPE_PRICE_ID_PROPERTY_SEAT`, `PROPERTY_INCLUDED_SEATS_ESSENTIALS=5`, `PROPERTY_INCLUDED_SEATS_PREMIUM=20`. Columns on `properties`: `stripe_customer_id`, `stripe_subscription_id`, `subscription_status`, `seats`, `stripe_seat_item_id`.
- **Membership**: businesses join a property via `property_tenants`; onboarding via `property_invites` and property applications (`/api/property/[slug]/applications/[id]`). Applications auto-create the tenant, an **owner staff record**, and a default location.
- **Portal**: custom-domain white-label site where AI discovery is **scoped to the property's businesses** (`handlePropertyFindBusinesses` in `chat/tool-handlers.ts`), never the global tenant pool.
- **Also**: property messaging (043/045), property waitlist (042). Property dashboard lives in `apps/web` at `/property/[slug]`.

## Restaurant Booking (Phase 1) — Blueprint
Goal: let restaurant tenants take bookings through Balkina **without integrating their external table-management system**, reusing the existing appointments/approval/deposit engine. Two **cleanly separated** flows, switched by a single new column.

### Core model — `services.service_type`
Add `services.service_type TEXT NOT NULL DEFAULT 'standard'` — values `'standard' | 'event' | 'table'`. This one column drives the service form (which fields show), the booking flow, pricing, and approval. The appointment's `booking_type` (Migration 047) is derived from the service's `service_type` at booking time.

**Phase 1 deliberately adds NO new "table"/"section"/"resource" entities.** Real table inventory + turn-times is Phase 2. In Phase 1, the **owner staff record acts only as the approver/notification target** — never as a table or hours source. Decisions reached:
- **Hours of operation** → the **service `timesheet`** (for restaurants), NOT staff hours. Do **not** migrate salon hours off staff — staff-hours remains correct for standard resource businesses. The split (service-hours for restaurants, staff-hours for salons) is intentional and selected by `service_type`.
- **Approval policy** → derived from `service_type` (`'table'` ⇒ request/pending; `'event'` ⇒ instant). Not the staff `requires_approval` flag.
- **Approver / who is notified** → the **owner staff record** (a real person). The owner may reassign to another staff (host/server) via the appointment edit panel.
- **Contract**: `service_type` of `'event'`/`'table'` MUST bypass the staff-hours slot engine (`check_availability` / staff `availability_schedule`), or the owner's default 9–5 schedule leaks in.

### Already built (Phase 1 backbone — done, Migration 047)
- `appointments.booking_type` (`'service'|'table'|'event'|'private_dining'`, default `'service'`) + `appointments.party_size`. `BookingType` in `/packages/shared`.
- `create_booking` chat tool + `/api/booking/create` accept/store `booking_type` + `party_size`; REST skips the 1:1 time-conflict check for non-`service` types.
- AI system prompts collect party size and frame tables/events as request-based.
- Display chips on customer mobile bookings, web dashboard appointments, and mobile tenant appointments.

### Flow A — Event / Set Menu (`service_type='event'`)
An event is a **ticket sale**: capacity-gated, instant-confirm, prepaid. **No staff.**
- **Maps to**: service = the event (Brunch, NYE Dinner, tasting menu). `price` = per head; `pricing_type='per_person'` ⇒ `total = price × party_size`. `capacity` = total seats/covers (the inventory). `deposit` = prepay. `duration` = seating length. `is_recurring` = one-off (off) vs recurring (on). `timesheet` window start = a **seating** (not a slot grid). `service_extras` = add-ons. `booking_limit_per_customer` = max seats per customer.
- **New field**: **Event date(s)** for one-offs → writes `service_special_days` (date + start_time). Recurring events use `is_recurring` + `timesheet` (day-of-week); the customer picks which occurrence date. **Finalized**: a non-recurring event REQUIRES at least one Event date (stored in `service_special_days`, using `date`+`start_time` only; `is_day_off`/`breaks` are N/A for events).
- **Event-type descriptor**: reuse `service_category`, **relabeled "Event type"** in event mode, with presets (Breakfast, Brunch, Lunch, Dinner, Special Event, Tasting Menu, Holiday). Shown as a tag under the name on the form and customer cards (e.g. "NYE Gala · *Dinner*"). The entity label is **"Experience"**.
- **Hidden fields**: Staff selection tab, "allow choose staff", custom duration, per-slot limiter (superseded by `capacity`).
- **Availability = capacity check** (NOT the slot engine): `seats_left = capacity − SUM(party_size) WHERE service_id=event AND start_time=seating AND status IN ('pending','approved','confirmed')`; bookable iff `seats_left ≥ party_size`.
- **Confirmation**: instant (`status='confirmed'`) when seats remain; deposit via the existing Stripe deposit flow. `staff_id` = null. `booking_type='event'`.
- **Defaults (open to revisit)**: v1 supports a single seating per event date (multiple seatings = repeat the date/window); events are instant-confirm-with-optional-deposit (no approval).

### Flow B — Request-Only Table (`service_type='table'`)
A request is a **reservation the venue confirms**: open-hours-based, staff-approved, pay-later. **No staff resource, no capacity enforcement in Phase 1.**
- **Maps to**: service = "Table Reservation". `duration` = turn time. `timesheet` = **open hours**. `booking_limit_per_customer` = max active reservations. Optional `deposit` = no-show hold. Optional `booking_limit_per_slot` = soft buffer (allocation released to Balkina). Optional `service_extras` = pre-order.
- **Hidden / N/A fields**: Price (free), pricing_type, capacity, is_recurring, custom duration, "allow choose staff", Staff selection tab.
- **Availability**: do **not** generate slots via the staff-hours engine. Validate the requested time is **within the service `timesheet` open hours**; the venue confirms. Overlapping requests at the same time are allowed (the REST conflict-skip already covers non-`service` types; ensure the chat path also does not block).
- **Confirmation**: always `status='pending'`; approval required (from `service_type='table'`). Owner staff = approver/notification recipient; may reassign on approval. `party_size` = guests. `booking_type='table'`.

### Restaurant vocabulary / labels (Option A + B)
- `tenants.business_type TEXT NOT NULL DEFAULT 'service'` (`'service' | 'hospitality'`). Migration 049 introduced this as `'standard' | 'restaurant'`; **Migration 050 renamed the buckets** to the broader `service` (appointments & bookings) / `hospitality` (reservations & events) so the second bucket covers cafés/bars, event venues, and hotels — not just restaurants. `getLabels`/`normalizeBusinessType` in `/packages/shared` map the legacy values for safety.
- Central `LABELS` map in `/packages/shared` keyed by `business_type` (single source of truth). Mapping for `hospitality`: service→"Experience", services→"Menu", staff→"Host", book→"Reserve", appointment→"Reservation".
- **Option A (do first)**: inject hospitality vocabulary into the AI chat system prompt when `business_type='hospitality'` (smallest change, biggest customer-facing impact).
- **Categories taxonomy (Migration 050)**: `categories.business_type` (`'service' | 'hospitality'`) splits the taxonomy. Registration shows only the categories matching the chosen bucket, grouped under their parent. Hospitality group children: Restaurant, Café / Bar, Events Venue / Private Dining, Hotel / Resort.
- **Onboarding plans**: `/onboarding/select-plan` is driven from `/api/plans` → the admin-managed `subscription_plans` table (same source as the marketing pricing page), and `/api/checkout` looks up the Stripe price by `planId`. Plans without a `stripe_price_id` are hidden. Do NOT hardcode plan names in onboarding (the old Starter/Pro/Enterprise hardcode caused "Plan not configured").
- **Option B (then)**: point tenant-dashboard headings/nav and customer chat cards at the same `LABELS` map. Skip per-tenant custom terminology (Option C) until requested.

### Pending build tasks (suggested order)
1. **Events first** (self-contained, no engine change, high-ticket): `services.service_type` migration + service-form type switch with per-type show/hide/relabel; Event date field → `service_special_days`; per-person pricing; capacity check; instant-confirm + deposit.
2. **Request tables**: service-timesheet open-hours + "within hours" validation; approval-from-`service_type`; bypass staff slot engine; owner staff as approver; chat path overlap allowance.
3. **Vocabulary**: `tenants.business_type` + `LABELS` map + AI prompt vocab + dashboard/chat labels.
4. **Onboarding consolidation** (below) — parallel, benefits all businesses.

## Tenant Onboarding Consolidation (waitlist + self-serve)
Today the **owner staff record + default location + default schedule** are auto-provisioned only on managed paths (`admin/waitlist/setup`, property applications) — **not** on self-serve `auth/register` (which relies on the onboarding wizard to prompt). This is needed by **all** businesses (a tenant can't take bookings without a staff record).

- Extract a single server-side `provisionTenantDefaults(tenantId, owner)` helper (service-role) that creates: the **owner staff** (active, `user_id` linked, default schedule), a **default location**, and anything else the waitlist setup does. Make it **idempotent** (skip if owner-staff already exists).
- Call it from **all three** onboarding paths (waitlist setup, property applications, self-serve) so they cannot drift. Wire self-serve at the server-side tenant-creation point (not client register code).
- Before building, audit `apps/admin/.../waitlist/setup/route.ts` to enumerate the full set of provisioned defaults to port.
