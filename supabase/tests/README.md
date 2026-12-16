# Database tests (local only)

These run on a throwaway Postgres on a developer machine. **Never run them in Supabase** (`00_stub_auth.sql` fakes the login system).

    createdb scan
    psql -d scan -f supabase/tests/00_stub_auth.sql -f supabase/schema.sql -f supabase/005_pack_slips.sql -f supabase/tests/slips_test.sql

The last lines print how many checks passed and failed. Slip tests: 78 of 78 pass. Tool tests (add `-f supabase/006_tools.sql -f supabase/tests/tools_test.sql`): 27 of 27 pass. Tools-on-slips tests (add `-f supabase/006_tools.sql -f supabase/008_slip_tools.sql -f supabase/tests/slip_tools_test.sql`): 20 of 20 pass.
