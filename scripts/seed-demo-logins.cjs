/**
 * Demo / test logins used by the guides (docs/HR-Payroll-*-Guide.pdf). Run after the demo seed
 * (scripts/seed-demo-workflow.cjs) on a DEMO or TEST database only, never on a live company database.
 *
 *   node scripts/seed-demo-logins.cjs --yes=<database name>
 *
 * Adds the standard roles when missing, creates (or resets) these staff logins and sets the employee logins made by
 * the demo seed (demo.usman, demo.rabia) to the same password. Every password is DemoPass-2026; change them after a
 * demo that other people can reach.
 *   admin@demo.local     Super Admin         admin2@demo.local   Super Admin (second approver)
 *   hr@demo.local        HR Manager          payroll@demo.local  Payroll Specialist (prepares)
 *   approver@demo.local  Payroll Specialist (approves)
 */
const bcrypt = require('bcryptjs');
const dotenv = require('dotenv');
const pg = require('pg');
const { ensureDefaultRoles } = require('../server/default-roles.cjs');

dotenv.config({ path: ['.env.local', '.env'], quiet: true });
const PASSWORD = 'DemoPass-2026';
const STAFF = [
  ['u-demo-admin', 'admin', 'admin@demo.local', 'role-admin', 'Demo Administrator'],
  ['u-demo-admin2', 'admin2', 'admin2@demo.local', 'role-admin', 'Second Administrator'],
  ['u-demo-hr', 'hr', 'hr@demo.local', 'role-hr', 'HR Officer'],
  ['u-demo-payroll', 'payroll', 'payroll@demo.local', 'role-payroll', 'Payroll Preparer'],
  ['u-demo-approver', 'approver', 'approver@demo.local', 'role-payroll', 'Payroll Approver'],
];

(async () => {
  if (process.env.NODE_ENV === 'production') throw new Error('Refused: NODE_ENV is production. Demo logins are for demo and test databases only.');
  const url = process.env.DATABASE_URL?.trim();
  if (!url) throw new Error('DATABASE_URL is not set (.env.local or environment).');
  const db = new pg.Pool({ connectionString: url });
  try {
    const database = (await db.query('SELECT current_database() AS name')).rows[0].name;
    const confirm = process.argv.slice(2).find(arg => arg.startsWith('--yes='))?.slice(6);
    if (confirm !== database) throw new Error(`This creates demo logins with a published password in database "${database}". Re-run with --yes=${database} (demo or test databases only).`);
    const added = await ensureDefaultRoles(db);
    const hash = await bcrypt.hash(PASSWORD, 10);
    const now = new Date().toISOString();
    for (const [id, username, email, roleId, displayName] of STAFF) {
      const data = { id, username, email, displayName, fullName: displayName, roleId, status: 'Active', passwordHash: hash, passwordChangedAt: now };
      await db.query(`INSERT INTO users(id, username, email, role_id, status, data) VALUES($1,$2,$3,$4,'Active',$5::jsonb)
        ON CONFLICT (id) DO UPDATE SET username=EXCLUDED.username, email=EXCLUDED.email, role_id=EXCLUDED.role_id, status='Active', data=EXCLUDED.data, updated_at=now()`,
      [id, username, email, roleId, JSON.stringify(data)]);
    }
    const employees = await db.query(`UPDATE users SET data = jsonb_set(data, '{passwordHash}', to_jsonb($1::text)), updated_at=now()
      WHERE username IN ('demo.usman', 'demo.rabia') RETURNING username, email`, [hash]);
    console.log(`Roles added: ${added}. Staff logins: ${STAFF.map(item => item[2]).join(', ')}.`);
    console.log(`Employee logins: ${employees.rows.map(row => row.email).join(', ') || 'none (run the demo seed first)'}.`);
    console.log(`Password for all: ${PASSWORD}`);
  } finally {
    await db.end();
  }
})().catch(error => { console.error(error.message); process.exit(1); });
