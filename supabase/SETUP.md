# Supabase setup (about 10 minutes)

This gives the app one shared database and real sign-in, so roles are enforced by the server and not just the app.

## Roles
| Role | Can do |
|---|---|
| **Admin** | Everything, plus approve new people and change roles |
| **Manager** | Add/edit/delete materials, correct counts, start and approve cycle counts, import/export, undo any scan |
| **Warehouse** | Scan in/out, see stock and history, undo own scan for 15 minutes, do blind counts |
| **Pending** | A new sign-up. Sees nothing until an admin approves them |

## Locations
Stock, history, counts and low-stock minimums are kept per location. The material list (SKUs) is shared. Admins see every location; everyone else only the locations an admin assigns them (Team tab). Anyone can transfer material from a location they work in to any active location. **2100 Byberry** is created automatically; add more on the Team tab.

Only `@carrduff.com` emails can sign up. `pkramm@carrduff.com` becomes the first admin automatically (change this in `schema.sql` if needed).

## Steps
1. Go to supabase.com, sign up, and choose **New project**. Name it `carr-duff-scanner`, set a database password (save it), pick a US region.
2. Open **SQL Editor > New query**, paste all of `supabase/schema.sql`, press **Run**. You should see "Success".
   - **Already ran the first version?** Run `supabase/002_locations.sql` instead. It keeps people and roles but clears test materials, scans and counts, so only use it before real data is loaded.
3. Open **Authentication > URL Configuration**. Set **Site URL** to the app's Pages link and add the same link under **Redirect URLs**.
4. Open **Project Settings > API**. Copy the **Project URL** and the **anon public** key.
5. Give those two values to Claude. The anon key is designed to be public, since the database rules protect the data. Never share the **service_role** key with anyone.

## Adding people
Easiest: on the **Team** tab press **+ Add person**, enter their work email, role and locations. When they sign up with that email they are approved immediately. (`supabase/004_people.sql` adds this; it is already in `schema.sql`.)

Other ways:
- They open the app and sign up with their work email, then confirm the email.
- You approve them under **Team**, pick their role, and tap their locations line to choose where they can work.
- Supabase's built-in email is limited to a few messages per hour. For a big rollout, create users under **Authentication > Users > Add user** with "Auto confirm" ticked, or set up a custom email sender later.

## Pack slips (migration 005)

Run `supabase/005_pack_slips.sql` in the SQL Editor after `schema.sql` (or after 002 to 004 on an existing project).
It adds pack slips, sign-off, box scanning, the fleet list, saved job details, dashboard access and reminder timers.
It is safe to run twice. After it runs:

1. Sign in as an Admin, open **Team**, and add the fleet under **Fleet** (names exactly as in Samsara).
2. Open **Team > Manage** on anyone who should see the Dashboard and tick **Can see the Dashboard** (Admins always can).
3. `config.js` has an `ENV` switch. `"test"` points at the test project and shows a red banner; set it to `"live"` only after 005 has been run on the live project.

## Tools (migration 006)

Run `supabase/006_tools.sql` in the SQL Editor (open the file on GitHub, click Raw, Ctrl+A, Ctrl+C, paste, Run). It needs `schema.sql` and `005_pack_slips.sql` first. Safe to run twice.
It adds the Tools tab: tools with their own ID and barcode (T-0001), counted items (ladders, cords), check-out to a job, truck or person, returns with a condition, service dates, and usage reports. Until it is run, the Tools tab stays hidden and nothing else changes.

## Tab and Dashboard access (migration 007)

Run `supabase/007_access.sql` (needs `schema.sql` and `005_pack_slips.sql`; safe to run twice). It lets an Admin choose, per person, which tabs they see and which Dashboard view they get (Full, Slips & approvals, Stock & purchasing, Tool crib). It works for people not yet signed up too: the settings are applied when they sign up with their invited email.
This hides things in the app. It does not change what the database lets an approved person read.

## 008: tools on a pack slip (run after 005 and 006)

Paste `008_slip_tools.sql` into the SQL Editor and Run. Then, when staging a slip, "Add a tool" checks each tool out to the job right away. The tools print on the pack slip and show on the slip card. When a cancel is signed off by a second manager, the material goes back to stock and the tools are returned automatically. If any tool is unavailable, the whole slip fails and nothing is taken.

## 009: truck types and the Organization tab (run after 005)

Paste `009_fleet_kind.sql` into the SQL Editor and Run. Then paste `fleet_import.sql` (the Samsara fleet with types) and Run. The Team tab is now called Organization; its sections open and close, and Fleet is grouped by type with a search box.
