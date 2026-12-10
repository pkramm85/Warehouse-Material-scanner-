// Public connection details for the shared database.
// The anon/publishable key is designed to be public: the database's security rules
// (supabase/schema.sql and the numbered migrations) decide what each signed-in person can read or change.
// NEVER put a service_role or secret key in this file.
//
// ENV picks the database. "test" shows a red TEST DATABASE banner so nobody confuses it with the live app.
// The pack-slip work lives on the phase1-pack-slips branch and uses the TEST project.
// Before merging to main: run supabase/005_pack_slips.sql on the live project, then set ENV to "live".
const ENV = "test";
const DB = {
  live: { url: "https://rcgfjtmkiygkytvvaskx.supabase.co", key: "sb_publishable_iEu11rh-ULrpS9D8Jv9kAA_Kw1dhPVP" },
  test: { url: "https://xvwhwxokyhqppousvapz.supabase.co", key: "sb_publishable_1GlaznahzrVJV2GGcNzb9Q_UR_uAgui" },
};
window.APP_CONFIG = { ...DB[ENV], env: ENV };
