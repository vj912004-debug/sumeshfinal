// Throw-away server for the browser tests: database in memory, demo data, known passwords.
process.env.APP_SECRET ??= 'only-for-tests-only-for-tests'; process.env.ADMIN_EMAIL = 'admin@erp.local'; process.env.ADMIN_PASSWORD = 'Admin-pass-123'; process.env.DATABASE_URL = ''; process.env.RATE_FACTOR = '100'
const { boot } = await import('../api/src/main.ts'), D = await import('../api/src/db.ts'), { demo } = await import('../api/src/demo.ts'), { hash } = await import('../api/src/auth.ts')
await boot({ memory: true, port: +(process.env.PORT ?? 3100), jobs: false, quiet: true, before: async () => {
  const co = (await D.db.one("select id from records where doctype='company_profile' order by created_at limit 1"))!.id, d = await demo(co), pw = await hash('Admin-pass-123')
  await D.db.q('update users set must_change=false'); const add = (email: string, role: string, o: { emp?: string; cust?: string } = {}) => D.db.q('insert into users(email,name,role,companies,password,employee_id,customer_id,must_change) values ($1,$2,$3,$4::uuid[],$5,$6,$7,false)', [email, role + ' user', role, [co], pw, o.emp ?? null, o.cust ?? null])
  await add('sales@erp.local', 'Sales', { emp: d.emp.sales.id }); await add('service@erp.local', 'Service', { emp: d.emp.svc.id }); await add('customer@erp.local', 'Customer', { cust: d.trf.id }); await add('gate@erp.local', 'Gate')
} })
export {}
