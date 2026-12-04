# Studizz1

A single-studio rehearsal and recording site with room availability, account sign-in, bookings, events, and a studio manager dashboard. Supabase provides PostgreSQL storage and authentication.

## GCash booking deposits

New booking requests require a 50% GCash deposit. Unpaid dates are held for 24 hours; submitted references stay reserved until an owner or admin verifies them. Approval confirms every date in the request, while rejection releases them. The remaining balance is shown to the customer and is due at the studio. Refunds are handled manually.

For an existing Supabase project, run `supabase/booking_downpayments.sql` after the current schema and other booking migrations. The public GCash account name and number are configured in `js/supabase-config.js`. A GCash QR image is not configured; customers are shown the wallet number.

forgot password 
picture after see availability before booking
add dark and light mode -- "gaw"
