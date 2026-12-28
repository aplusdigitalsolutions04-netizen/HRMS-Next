// Every table must compare text the same way as employees. A table made by the app gets the database's default rules
// (collation), which on some servers differ from the older tables. Comparing the two then fails with
// "Illegal mix of collations", and the page shows nothing. This brings the other tables to the rules of
// employees.emp_code. Only the comparison rules change; the data stays as it is.
import type { Pool } from 'mysql2/promise';

export async function alignTextRules(p: Pool, onlyTable?: string): Promise<void> {
  try {
    const [emp] = await p.query<any[]>("SELECT COLLATION_NAME AS c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'employees' AND COLUMN_NAME = 'emp_code'");
    const target = String(emp[0]?.c || '');
    if (!/^[a-z0-9_]+$/i.test(target)) return;
    // binary columns (JSON and the like) are meant to differ
    const [rows] = await p.query<any[]>(
      `SELECT DISTINCT c.TABLE_NAME AS t FROM information_schema.COLUMNS c
       JOIN information_schema.TABLES x ON x.TABLE_SCHEMA = c.TABLE_SCHEMA AND x.TABLE_NAME = c.TABLE_NAME AND x.TABLE_TYPE = 'BASE TABLE'
       WHERE c.TABLE_SCHEMA = DATABASE() AND c.COLLATION_NAME IS NOT NULL AND c.COLLATION_NAME <> ? AND c.COLLATION_NAME NOT LIKE '%\\_bin'
         ${onlyTable ? 'AND c.TABLE_NAME = ?' : ''}`,
      onlyTable ? [target, onlyTable] : [target]
    );
    if (!rows.length) return;
    const charset = target.split('_')[0];
    // one connection with the foreign key check off, so both sides of a link can be changed one after the other
    const conn = await p.getConnection();
    try {
      await conn.query('SET FOREIGN_KEY_CHECKS = 0');
      for (const { t } of rows) {
        try {
          await conn.query(`ALTER TABLE \`${String(t).replace(/`/g, '')}\` CONVERT TO CHARACTER SET ${charset} COLLATE ${target}`);
          console.log(`[schema] ${t} now uses ${target}`);
        } catch (e: any) { console.error(`[schema] could not change the text rules of ${t}:`, e?.message || e); }
      }
    } finally {
      await conn.query('SET FOREIGN_KEY_CHECKS = 1').catch(() => {});
      conn.release();
    }
  } catch (e: any) { console.error('[schema] text rules check skipped:', e?.message || e); }
}
