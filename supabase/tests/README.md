# Database tests (local only)

These run on a throwaway Postgres on a developer machine. **Never run them in Supabase** (`00_stub_auth.sql` fakes the login system).

    createdb scan
    psql -d scan -f supabase/tests/00_stub_auth.sql -f supabase/schema.sql -f supabase/005_pack_slips.sql -f supabase/tests/slips_test.sql

The last lines print how many checks passed and failed. 78 of 78 pass.
