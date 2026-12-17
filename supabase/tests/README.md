# Database tests (local only)

These run on a throwaway Postgres on a developer machine. **Never run them in Supabase** (`00_stub_auth.sql` fakes the login system).

    createdb scan
    psql -d scan -f supabase/tests/00_stub_auth.sql -f supabase/schema.sql -f supabase/005_pack_slips.sql -f supabase/tests/slips_test.sql

The last lines print how many checks passed and failed. Slip tests: 78 of 78 pass. Tool tests (add `-f supabase/006_tools.sql -f supabase/tests/tools_test.sql`): 27 of 27 pass. Tools-on-slips tests (add `-f supabase/006_tools.sql -f supabase/008_slip_tools.sql -f supabase/tests/slip_tools_test.sql`): 20 of 20 pass.

Admin self-approve tests (010): add `-f supabase/006_tools.sql -f supabase/008_slip_tools.sql -f supabase/010_admin_self_approve.sql -f supabase/tests/admin_self_test.sql`. 11 of 11 pass. With 010 applied, the slip, tool and slip-tool suites still pass (78, 27, 20).

Box count tests (011): add `-f supabase/011_box_count.sql -f supabase/tests/box_count_test.sql`. 10 of 10 pass.

Close-out tests (012): add `-f supabase/012_close_out.sql -f supabase/tests/close_out_test.sql`. 18 of 18 pass.
