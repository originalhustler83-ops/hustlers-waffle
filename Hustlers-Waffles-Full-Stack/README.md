# Hustlers Waffles — ordering website and Hustlers HQ

Version 1.0 working application prototype • December 2026

This package has a customer-facing website using the existing Hustlers logo and food imagery, a shared server-side SQLite reservation database, role-protected owner dashboard, and Stripe Checkout integration code. It has not been deployed to your live Netlify website. It uses no third-party runtime packages. Real Stripe payments have not been tested or enabled.

## Open the demonstration

1. Extract the ZIP into a folder. Install Node.js **24 or later** from https://nodejs.org if not already installed.
2. On Windows, double-click **START DEMO - Windows.cmd**. If the browser opens before the server starts, refresh the page. Alternatively open a terminal inside this folder and run `npm run demo`.
3. Customer website: **http://localhost:4173/**
4. Owner dashboard: **http://localhost:4173/admin**
5. Sign into Hustlers HQ using the local-demo-only login:
   - Email: `owner@hustlers.demo`
   - Password: `HustlersDemo!2027`

Use a separate private/incognito window for the customer account, because customer and owner sessions are separate roles. Create a sample customer account with fictional details, pick a date, add two meals and confirm the demo reservation. In the owner dashboard, select that same date and view the reservation and production sheet. Mark it preparing, ready and completed. Demo orders and accounts are shared between browser sessions using the local database. They do not charge a card, contact a customer, or create orders on Netlify.

The demo database lives at `data/demo.sqlite`; stop the server using Ctrl+C. To reset only the demo, stop it and delete the demo database and any accompanying SQLite journal files. Do not delete a production database.

## Confirmed business rules

- Thursday to Sunday at launch.
- One individual meal = one meal slot.
- Up to 25 individual meals per evening: 5 delivery and 20 collection. Separate quotas are enforced atomically on the server, even if multiple customers book at once.
- Minimum 14 days in advance, default maximum 90 days in advance (configurable).
- £5 delivery per reservation; not £5 per meal.
- Stripe for real payments.
- Hustlers Club: a single reward applies to one individual meal, not a whole group booking.
- Initial location: Thornton Heath, Croydon. Additional locations are manageable in Hustlers HQ.
- The loan application forecast used capacity of 20 meals per night; the new booking limit is operational capacity, not a new forecast or a guaranteed level of demand.

## Provisional defaults (confirm before launch)

- £30 Classy, £35 Luxury and £40 Royal meal examples from the latest reservation preview. Verify all inclusions, prices and actual recipe allergen details.
- Delivery windows 5–7 pm; collection 8–10 pm. These are time preferences, not independently capped half-hour production slots. Test real routes and meal quality before offering them.
- Configured outward postcode prefixes are examples, not a verified five-mile radius. Check the delivery zone and full addresses before dispatch.
- Demo reward: 10% off one individual meal after two completed meals. This is a test rule only. Production rewards start disabled until owner confirms terms.
- Booking limit can be temporarily lowered or an evening closed. Already-booked reservations remain intact. Moving opening weekdays or handover windows does not move existing reservations automatically: reconcile affected orders manually first.

## Hustlers HQ

- Overview: selected service date, location, confirmed meals, payment totals and quota usage.
- Reservations: see items, quantities, customer contact details, fulfilment and payment state; progress confirmed → preparing → ready → completed.
- Production sheet: aggregated quantities by meal/waffle, delivery run and collection list; print.
- Menu: edit price, description, variants, allergens, image and availability.
- Locations: manage location and service hours, independent quotas, delivery charge, postcode prefixes and private collection instructions.
- Availability: date-level capacities and closures.
- Hustlers Club: customer completed meals and available rewards; editable programme rules.
- Settings: advance booking window, loyalty controls and stop/start bookings.

## Deployment and Stripe

Deploy the Node application on a host supporting Node 24 and a **persistent disk** with backups. Static Netlify hosting by itself cannot run the persistent SQLite backend. Keep the existing site unchanged until you have tested and approved the replacement. A custom domain can be pointed to the new host only after configuration. A Dockerfile is included for a single-instance container host. Do not run multiple independent SQLite replicas. Keep test, demo and live data separate.

Use the host's private environment settings, based on `.env.example`. Do not place real credentials in frontend source, chat, this ZIP, or a public repository. Set a unique secure owner email/password. Set the public HTTPS `BASE_URL`, persistent private `DB_PATH`, and `PAYMENT_MODE=stripe_test` with your Stripe test secret key and webhook signing secret. Configure Stripe to send `checkout.session.completed`, `checkout.session.expired`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, and `charge.refunded` events to `https://YOUR-DOMAIN/api/stripe/webhook`. The server verifies signatures and amounts, and waits for paid confirmation before changing an order to confirmed. Card details never touch Hustlers' server. Stripe Checkout handles payment; the order code uses server-side prices rather than trusting client totals.

Run test card payment, cancel, redirect, expired checkout, duplicate webhooks, refund and failed payment tests with Stripe before enabling live mode. A pending payment reserves its meal capacity until Stripe verifies completion or expiration. If a network failure leaves a pending order without a known checkout session, investigate in Stripe and retry the original order before manually releasing capacity; there is no automatic reconciliation job yet. Paid refunds must be initiated in the Stripe Dashboard; the webhook updates a fully refunded order. Do not simulate refunds by deleting orders.

After approval, configure a separate live database and live credentials; verify location, menu, collection instructions and customer policies. Set loyalty terms and open bookings from Hustlers HQ only when ready.

## Launch checklist — still required

- Confirm hosting/HTTPS and Stripe test-mode end-to-end validation; test live configuration safely.
- Verify the final menu, prices, allergens, food business readiness, exact opening/delivery/collection times and delivery radius. Publish legally appropriate food/allergen, privacy, cancellation and refund information before taking orders.
- Implement and verify email ownership, password recovery, order confirmation and email notification workflows; not included in this version.
- Verify accounts, owner access, access logs, backups/restore and production security. Add monitoring and automated Stripe reconciliation; review pending payments manually until this is built. Use unique owner credentials; demo credentials are never valid in a fresh production database.
- Test accessibility/mobile UI, concurrent customers, fulfilment and realistic production capacity. Test all browser screens on the intended host. API test coverage is included; this turn's local browser executable was unavailable, so the newly connected browser screens still need full visual/end-to-end QA.
- Obtain owner approval and only then switch the existing domain to the new service.

## Automated checks

From the folder run `npm test`. The included test creates a disposable SQLite database and verifies actual API behaviour: opening days, 14-day lead time, independent 20 and 5 meal caps, concurrent checkout capacity, idempotency, customer/owner access, data persistence across restarts, admin capacity and menu updates, postcode checking, completion and the one-meal-only loyalty reward. It does not use Stripe or real customer data.

This is a functioning local prototype and deployment starting point, not a certified production-ready commerce system.
