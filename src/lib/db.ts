// @ts-nocheck
import mysql, { Pool, RowDataPacket, ResultSetHeader, FieldPacket } from 'mysql2/promise';
import { scopeSql, scopeCompany, setDefaultCompany, DIRECT_TABLES, GLOBAL_SETTING_SQL } from './company-scope';

let pool: Pool | null = null;
let schemaReady: Promise<void> | null = null;

// A database created from an older hr.sql can be missing columns/tables the app now
// uses (employees.pay_mode, salary_structures.ctc, employee_credentials, ...), which
// shows up as random "Unknown column" 500 errors. Once per server start, add whatever
// is missing. Everything here is additive (ADD COLUMN / CREATE TABLE IF NOT EXISTS), so
// it never changes or removes existing data, and a failure is logged but never blocks.
const REQUIRED_COLUMNS: Record<string, Record<string, string>> = {
  email_templates: {
    cc_emails: 'TEXT NULL',
    bcc_emails: 'TEXT NULL',
  },
  letterhead_settings: {
    placement: "VARCHAR(10) NOT NULL DEFAULT 'auto'",
  },
  letters_issued: {
    emailed_at: 'DATETIME NULL',
    emailed_to: 'VARCHAR(150) NULL',
    emailed_by: 'VARCHAR(150) NULL',
    no_date: 'TINYINT(1) NOT NULL DEFAULT 0', // 1 = the letter is made without a date printed on it
  },
  announcements: {
    audience: 'TEXT NULL', // empty = all employees; else a JSON list of the employee ids it is for
  },
  company_settings: {
    theme_color: 'VARCHAR(9) NULL', // the company's brand colour (#rrggbb); empty = the standard brown
    joining_address: 'TEXT NULL', // where a new employee reports on the first day (offer / appointment letters)
    office_address: 'TEXT NULL', // where the office is (the company address is the registered / postal one)
    hr_contact_name: 'VARCHAR(120) NULL', // filled into the letters (HR contact name / phone) so they need not be typed each time
    hr_contact_phone: 'VARCHAR(40) NULL',
  },
  companies: {
    drive_folder_id: 'VARCHAR(100) NULL', // the company's folder on Google Drive (the first company uses the Drive root folder itself)
  },
  hr_admins: {
    must_change_password: 'TINYINT(1) NOT NULL DEFAULT 0',
    all_companies_access: 'TINYINT(1) NOT NULL DEFAULT 0', // 1 = works in every company (the Admin always does)
  },
  // HR and HR Staff are no longer built-in roles: the roles are made on the Roles page. access_level says which menu the role opens:
  // 'HR' = the full HR menu (employees, masters, announcements, attendance update ...), 'HR_STAFF' = the standard one.
  system_roles: {
    access_level: "VARCHAR(10) NOT NULL DEFAULT 'HR_STAFF'",
  },
  employees: {
    employee_code: 'VARCHAR(50) NULL', // typed by HR (separate from the Employee ID / emp_code that attendance and payroll use)
    profile_edit_allowed: 'TINYINT(1) NOT NULL DEFAULT 0',
    drive_folder_id: 'VARCHAR(120) NULL',
    reminder_count: 'INT NOT NULL DEFAULT 0',
    last_reminder_on: 'DATETIME NULL',
    manager_id: 'VARCHAR(36) NULL',
    // Which approval rules apply to this person's own requests: empty = a normal employee, or the id of a role from the Roles page (e.g. HR).
    approval_group: 'VARCHAR(36) NULL',
    is_deleted: 'TINYINT(1) NOT NULL DEFAULT 0',
    deleted_at: 'DATETIME NULL',
    hr_remarks: 'TEXT NULL',
    bank_document: 'VARCHAR(255) NULL',
    additional_documents: 'TEXT NULL',
    official_email: 'VARCHAR(150) NULL',
    official_gmail: 'VARCHAR(150) NULL', // a second official email (Gmail), next to the webmail
    official_no: 'VARCHAR(50) NULL',
    pay_mode: "VARCHAR(20) NULL DEFAULT 'Online'",
    required_documents: 'TEXT NULL',
    exit_date: 'DATE NULL', // set when an employee is dropped or deleted - the Attrition report reads it
  },
  // A step whose person may send the request up to the next step (the Admin) instead of deciding it.
  approval_workflow_steps: {
    escalate_to_next: 'TINYINT(1) NOT NULL DEFAULT 0',
  },
  // The approval engine (manager -> HR) is used by leave, WFH and regularization requests.
  leave_requests: {
    skip_dates: 'TEXT NULL',
    workflow_id: 'VARCHAR(36) NULL',
    current_step: 'INT NULL',
  },
  wfh_requests: {
    workflow_id: 'VARCHAR(36) NULL',
    current_step: 'INT NULL',
  },
  // Missed punch / late coming go to the reporting manager first, then HR (same approval engine as leave).
  attendance_regularizations: {
    workflow_id: 'VARCHAR(36) NULL',
    current_step: 'INT NULL',
  },
  // Candidates who do not answer are moved to the No Response list (and back when they answer).
  interview_candidates: {
    no_response: 'TINYINT(1) NOT NULL DEFAULT 0',
    no_response_on: 'DATETIME NULL',
    no_response_note: 'VARCHAR(300) NULL',
    follow_up_count: 'INT NOT NULL DEFAULT 0',
    last_follow_up_on: 'DATETIME NULL',
  },
  // Own mailbox: the incoming (IMAP) server next to the outgoing (SMTP) one that was already stored.
  user_email_accounts: {
    imap_host: 'VARCHAR(255) NULL',
    imap_port: 'INT NULL',
    is_default: 'TINYINT(1) NOT NULL DEFAULT 0',
  },
  salary_structures: {
    el_frequency_id: 'INT NULL',   // EL Frequencies master; empty = the company-wide setting
    statutory_off: 'VARCHAR(200) NULL',   // codes of statutory deductions this employee is left out of (comma separated)
    extra_components: 'TEXT NULL',
    ctc: 'FLOAT NULL',
    ctc_period: "VARCHAR(10) NULL DEFAULT 'monthly'",
  },
  payslips: {
    extra_work_days: 'FLOAT NOT NULL DEFAULT 0',
    extra_work_pay: 'FLOAT NOT NULL DEFAULT 0',
    variable_pay: 'FLOAT NOT NULL DEFAULT 0',
    extra_components: 'TEXT NULL',
    // Draft -> Approved flow: employees only see APPROVED payslips; payslips that existed before stay APPROVED.
    status: "VARCHAR(20) NOT NULL DEFAULT 'APPROVED'",
    approved_by: 'VARCHAR(150) NULL',
    approved_on: 'DATETIME NULL',
  },
};
const REQUIRED_TABLES: string[] = [
  // Statutory deductions (PF, ESI, TDS ...): the rules and their rates are entered by HR (Payroll > Statutory Deductions); nothing is built in.
  `CREATE TABLE IF NOT EXISTS statutory_rules (
    id INT AUTO_INCREMENT PRIMARY KEY, code VARCHAR(20) NOT NULL, name VARCHAR(80) NOT NULL, kind VARCHAR(10) NOT NULL DEFAULT 'percent', enabled TINYINT(1) NOT NULL DEFAULT 0,
    wage_base VARCHAR(10) NOT NULL DEFAULT 'basic', employee_rate FLOAT NOT NULL DEFAULT 0, employer_rate FLOAT NOT NULL DEFAULT 0, wage_ceiling FLOAT NULL, eligible_below FLOAT NULL,
    fixed_amount FLOAT NOT NULL DEFAULT 0, min_amount FLOAT NULL, rounding VARCHAR(10) NOT NULL DEFAULT 'rupee', exemption FLOAT NOT NULL DEFAULT 0, cess FLOAT NOT NULL DEFAULT 0,
    slabs TEXT NULL, sort_order INT NOT NULL DEFAULT 100, UNIQUE KEY uq_stat_code (code))`,
  // Letters: the text templates (offer, appointment, ...) and every letter that was made for an employee.
  `CREATE TABLE IF NOT EXISTS letter_templates (
    letter_type VARCHAR(30) PRIMARY KEY, name VARCHAR(80) NOT NULL, body MEDIUMTEXT NOT NULL, updated_by VARCHAR(150) NULL, updated_at DATETIME NULL)`,
  // Words HR adds for the letters: a fixed text ({{hr_phone}}) or one that is asked for each time a letter is made.
  `CREATE TABLE IF NOT EXISTS letter_variables (
    var_key VARCHAR(40) PRIMARY KEY, label VARCHAR(80) NOT NULL, kind VARCHAR(10) NOT NULL DEFAULT 'text', value TEXT NULL,
    updated_by VARCHAR(150) NULL, updated_at DATETIME NULL)`,
  `CREATE TABLE IF NOT EXISTS letters_issued (
    id INT AUTO_INCREMENT PRIMARY KEY, ref_no VARCHAR(30) NULL, employee_id VARCHAR(36) NOT NULL, emp_code VARCHAR(50) NULL, letter_type VARCHAR(30) NOT NULL,
    title VARCHAR(100) NOT NULL, body MEDIUMTEXT NOT NULL, issued_by VARCHAR(150) NULL, issued_on DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, INDEX idx_letters_emp (employee_id))`,
  // Exit: one row for an employee who is leaving - dates, checklist and the full and final settlement.
  `CREATE TABLE IF NOT EXISTS employee_exits (
    id INT AUTO_INCREMENT PRIMARY KEY, employee_id VARCHAR(36) NOT NULL, emp_code VARCHAR(50) NULL, resignation_date DATE NOT NULL, last_working_day DATE NOT NULL,
    notice_days INT NOT NULL DEFAULT 30, reason VARCHAR(80) NULL, status VARCHAR(20) NOT NULL DEFAULT 'In Progress', checklist TEXT NULL, fnf_json TEXT NULL,
    fnf_total FLOAT NOT NULL DEFAULT 0, remarks VARCHAR(500) NULL, created_by VARCHAR(150) NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    settled_on DATETIME NULL, completed_on DATETIME NULL, UNIQUE KEY uq_exit_emp (employee_id))`,
  // Salary revision history: each change of a salary structure with the date it applies from, the reason, and the structure before and after.
  `CREATE TABLE IF NOT EXISTS salary_revisions (
    id INT AUTO_INCREMENT PRIMARY KEY, emp_code VARCHAR(50) NOT NULL, effective_from DATE NOT NULL, reason VARCHAR(40) NOT NULL DEFAULT 'Other', note VARCHAR(300) NULL,
    old_json TEXT NULL, new_json TEXT NOT NULL, old_total FLOAT NULL, new_total FLOAT NOT NULL DEFAULT 0, revised_by VARCHAR(150) NULL, created_at DATETIME NULL,
    INDEX idx_rev_emp (emp_code, effective_from))`,
  // Help Desk: an employee's question to HR (a ticket) and the messages of the conversation.
  `CREATE TABLE IF NOT EXISTS help_tickets (
    id INT AUTO_INCREMENT PRIMARY KEY, ticket_no VARCHAR(20) NULL, employee_id VARCHAR(36) NOT NULL, category VARCHAR(40) NOT NULL DEFAULT 'Other',
    subject VARCHAR(150) NOT NULL, status VARCHAR(20) NOT NULL DEFAULT 'Open', assigned_to VARCHAR(150) NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    resolved_at DATETIME NULL, INDEX idx_ht_employee (employee_id), INDEX idx_ht_status (status))`,
  `CREATE TABLE IF NOT EXISTS help_ticket_messages (
    id INT AUTO_INCREMENT PRIMARY KEY, ticket_id INT NOT NULL, author_type VARCHAR(10) NOT NULL, author_name VARCHAR(150) NULL, author_email VARCHAR(150) NULL,
    message TEXT NOT NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, INDEX idx_htm_ticket (ticket_id))`,
  // Notices HR posts for every employee to see on the home page.
  `CREATE TABLE IF NOT EXISTS announcements (
    id INT AUTO_INCREMENT PRIMARY KEY, title VARCHAR(150) NOT NULL, body TEXT NULL, is_pinned TINYINT(1) NOT NULL DEFAULT 0,
    starts_on DATE NULL, expires_on DATE NULL, created_by VARCHAR(150) NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP)`,
  // Document expiry: the date an employee's document (passport, licence, certificate ...) stops being valid, and the last reminder sent.
  `CREATE TABLE IF NOT EXISTS document_expiry (
    id INT AUTO_INCREMENT PRIMARY KEY, employee_id VARCHAR(36) NOT NULL, document_type VARCHAR(60) NOT NULL, expiry_date DATE NOT NULL,
    last_notice VARCHAR(10) NULL, updated_by VARCHAR(150) NULL, updated_at DATETIME NULL, UNIQUE KEY uq_doc_expiry (employee_id, document_type))`,
  `CREATE TABLE IF NOT EXISTS template_variables (id VARCHAR(64) PRIMARY KEY, name VARCHAR(100) NOT NULL, description VARCHAR(255), created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`,
  // API log: one row per call to /api (and per call refused before reaching a route, or failed in the browser). See lib/api-log.ts.
  `CREATE TABLE IF NOT EXISTS api_logs (
    id BIGINT AUTO_INCREMENT PRIMARY KEY, ref VARCHAR(12) NULL, created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    source VARCHAR(10) NOT NULL DEFAULT 'server', method VARCHAR(8) NULL, path VARCHAR(300) NULL, query_string VARCHAR(500) NULL,
    status INT NULL, duration_ms INT NULL, user_type VARCHAR(20) NULL, user_email VARCHAR(150) NULL, user_id VARCHAR(40) NULL,
    ip VARCHAR(64) NULL, user_agent VARCHAR(250) NULL, request_body TEXT NULL, error_message TEXT NULL, error_detail TEXT NULL,
    INDEX idx_api_logs_time (created_at), INDEX idx_api_logs_status (status), INDEX idx_api_logs_path (path(100)))`,
  `CREATE TABLE IF NOT EXISTS employee_credentials (
    id VARCHAR(36) PRIMARY KEY, employee_id VARCHAR(36) NOT NULL, employee_name VARCHAR(150), emp_code VARCHAR(50),
    email VARCHAR(150), password VARCHAR(255), status VARCHAR(20) DEFAULT 'draft', draft_id VARCHAR(36),
    created_by VARCHAR(255), created_at DATETIME DEFAULT CURRENT_TIMESTAMP, sent_at DATETIME NULL,
    KEY (employee_id), KEY (draft_id))`,
  `CREATE TABLE IF NOT EXISTS user_email_accounts (
    id VARCHAR(36) PRIMARY KEY, user_id VARCHAR(36) NOT NULL, user_type VARCHAR(20) NOT NULL,
    smtp_host VARCHAR(255) DEFAULT 'smtp.gmail.com', smtp_port INT DEFAULT 587, sender_email VARCHAR(255) NOT NULL,
    sender_name VARCHAR(255), app_password VARCHAR(500) NOT NULL, encryption VARCHAR(50) DEFAULT 'TLS',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME, UNIQUE KEY uq_user (user_id, user_type))`,
  `CREATE TABLE IF NOT EXISTS approval_workflows (
    id VARCHAR(36) NOT NULL PRIMARY KEY, module_key VARCHAR(50) NOT NULL UNIQUE, name VARCHAR(150) NOT NULL,
    is_active TINYINT(1) DEFAULT 1, created_at DATETIME DEFAULT CURRENT_TIMESTAMP)`,
  `CREATE TABLE IF NOT EXISTS approval_workflow_steps (
    id VARCHAR(36) NOT NULL PRIMARY KEY, workflow_id VARCHAR(36) NOT NULL, step_order INT NOT NULL,
    approver_type VARCHAR(20) NOT NULL, specific_user_id VARCHAR(36) NULL, label VARCHAR(100) NULL, KEY (workflow_id))`,
  // One row per company. The id is a GUID; it is what company_id holds everywhere else.
  `CREATE TABLE IF NOT EXISTS companies (
    id CHAR(36) NOT NULL PRIMARY KEY, name VARCHAR(150) NOT NULL, code VARCHAR(20) NULL, is_active TINYINT(1) NOT NULL DEFAULT 1,
    sort_order INT NOT NULL DEFAULT 0, created_at DATETIME NULL, UNIQUE KEY uq_company_name (name))`,
  // Which companies an admin login may work in (the Admin, and logins with all_companies_access, see every company without a row here).
  `CREATE TABLE IF NOT EXISTS user_companies (
    user_id CHAR(36) NOT NULL, company_id CHAR(36) NOT NULL, is_default TINYINT(1) NOT NULL DEFAULT 0, PRIMARY KEY (user_id, company_id), KEY idx_uc_company (company_id))`,
  `CREATE TABLE IF NOT EXISTS approval_rules (
    id CHAR(36) NOT NULL PRIMARY KEY, module_key VARCHAR(30) NOT NULL, name VARCHAR(120) NOT NULL,
    requester_group VARCHAR(36) NOT NULL DEFAULT 'EMPLOYEE', match_types TEXT NULL, min_days DECIMAL(5,1) NULL,
    steps TEXT NOT NULL, workflow_key VARCHAR(120) NULL, is_active TINYINT(1) NOT NULL DEFAULT 1,
    created_by VARCHAR(255) NULL, created_at DATETIME DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME NULL, KEY idx_module (module_key))`,
  `CREATE TABLE IF NOT EXISTS approval_actions (
    id VARCHAR(36) NOT NULL PRIMARY KEY, request_type VARCHAR(50) NOT NULL, request_id VARCHAR(36) NOT NULL, step_order INT NOT NULL,
    actor_type VARCHAR(20) NOT NULL, actor_id VARCHAR(36) NOT NULL, actor_name VARCHAR(150) NULL, action VARCHAR(20) NOT NULL,
    remarks TEXT NULL, acted_at DATETIME DEFAULT CURRENT_TIMESTAMP, KEY idx_request (request_type, request_id))`,
  `CREATE TABLE IF NOT EXISTS wfh_requests (
    id VARCHAR(36) PRIMARY KEY, employee_id VARCHAR(36) NOT NULL, start_date DATE NOT NULL, end_date DATE NOT NULL,
    reason TEXT, status VARCHAR(50) DEFAULT 'Pending', workflow_id VARCHAR(36), current_step INT,
    applied_on DATETIME DEFAULT CURRENT_TIMESTAMP, reviewed_by VARCHAR(255), reviewed_on DATETIME, rejection_reason TEXT)`,
  // "I forgot to punch" requests: the employee asks, HR approves, attendance is corrected.
  `CREATE TABLE IF NOT EXISTS attendance_regularizations (
    id VARCHAR(36) PRIMARY KEY, emp_code VARCHAR(50) NOT NULL, attendance_date DATE NOT NULL,
    in_time VARCHAR(20) NULL, out_time VARCHAR(20) NULL, request_type VARCHAR(30) DEFAULT 'Missed punch',
    reason TEXT, status VARCHAR(20) NOT NULL DEFAULT 'Pending',
    applied_on DATETIME DEFAULT CURRENT_TIMESTAMP, reviewed_by VARCHAR(255) NULL, reviewed_on DATETIME NULL, review_note TEXT NULL,
    KEY (emp_code), KEY (status), KEY (attendance_date))`,
  // Company assets (laptop, ID card, ...) and who has them.
  `CREATE TABLE IF NOT EXISTS assets (
    id VARCHAR(36) PRIMARY KEY, asset_tag VARCHAR(60) NOT NULL, asset_type VARCHAR(60) NOT NULL DEFAULT 'Other',
    name VARCHAR(150) NOT NULL, serial_no VARCHAR(120) NULL, notes TEXT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'Available', created_by VARCHAR(255) NULL, created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uq_asset_tag (asset_tag), KEY (status))`,
  `CREATE TABLE IF NOT EXISTS asset_assignments (
    id VARCHAR(36) PRIMARY KEY, asset_id VARCHAR(36) NOT NULL, employee_id VARCHAR(36) NOT NULL,
    assigned_on DATE NOT NULL, returned_on DATE NULL, condition_out VARCHAR(150) NULL, condition_in VARCHAR(150) NULL,
    notes TEXT NULL, assigned_by VARCHAR(255) NULL, returned_by VARCHAR(255) NULL,
    KEY (asset_id), KEY (employee_id))`,
  // Master list of asset types (Laptop, ID Card, ...). HR manages it; nothing is built in.
  `CREATE TABLE IF NOT EXISTS asset_types (
    id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(60) NOT NULL, is_active TINYINT(1) NOT NULL DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP, UNIQUE KEY uq_asset_type (name))`,
  // HR's permission for an employee to upload a document that is already in (one more upload, then it is used up).
  `CREATE TABLE IF NOT EXISTS document_reupload_permissions (
    id INT AUTO_INCREMENT PRIMARY KEY, employee_id VARCHAR(36) NOT NULL, document_type VARCHAR(50) NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'requested', note VARCHAR(300) NULL, requested_on DATETIME NULL,
    granted_by VARCHAR(255) NULL, granted_on DATETIME NULL, UNIQUE KEY uq_doc_perm (employee_id, document_type))`,
  // EL (earned leave) days: every Extra Work day earns one. One row per employee and month: what was earned that month, what was
  // credited to the balance (all at once at the end of the EL period, see el_frequencies) and the balance after it. Shown on the Salary Sheet.
  `CREATE TABLE IF NOT EXISTS el_ledger (
    id INT AUTO_INCREMENT PRIMARY KEY, emp_code VARCHAR(50) NOT NULL, month INT NOT NULL, year INT NOT NULL,
    earned_days FLOAT NOT NULL DEFAULT 0, credited_days FLOAT NOT NULL DEFAULT 0, balance_days FLOAT NOT NULL DEFAULT 0,
    period_months INT NOT NULL DEFAULT 1, updated_at DATETIME NULL, UNIQUE KEY uq_el_ledger (emp_code, month, year))`,
  // Master list of how often EL encashment is paid with the salary (Monthly, Quarterly, Half Yearly, Yearly). months = every how many months.
  `CREATE TABLE IF NOT EXISTS el_frequencies (
    id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(60) NOT NULL, months INT NOT NULL DEFAULT 1, is_active TINYINT(1) NOT NULL DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP, UNIQUE KEY uq_el_frequency (name))`,
  // The letterhead of the letters (one row): which header the PDF gets, the letterhead image, and the space left at the top and bottom.
  `CREATE TABLE IF NOT EXISTS letterhead_settings (
    id TINYINT PRIMARY KEY, mode VARCHAR(10) NOT NULL DEFAULT 'company', image MEDIUMTEXT NULL, placement VARCHAR(10) NOT NULL DEFAULT 'auto',
    top_mm INT NOT NULL DEFAULT 40, bottom_mm INT NOT NULL DEFAULT 25, updated_by VARCHAR(150) NULL, updated_at DATETIME NULL)`,
  // Master list of leave types (Annual, Sick, ...). HR manages it; the employee forms and filters read from it.
  `CREATE TABLE IF NOT EXISTS leave_types (
    id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(60) NOT NULL, is_active TINYINT(1) NOT NULL DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP, UNIQUE KEY uq_leave_type (name))`,
  // Master list of email template categories. request_kind links a category to a request mail
  // (leave / wfh / missed_punch / late_coming) so Settings > Request Mails only offers templates made for it.
  `CREATE TABLE IF NOT EXISTS template_categories (
    id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(100) NOT NULL, request_kind VARCHAR(30) NULL,
    is_system TINYINT(1) NOT NULL DEFAULT 0, created_at DATETIME DEFAULT CURRENT_TIMESTAMP, UNIQUE KEY uq_template_category (name))`,
  // Master list of request types (Leave, Work From Home, Missed punch, Late coming, ...): what a request mail can be for.
  `CREATE TABLE IF NOT EXISTS request_types (
    id INT AUTO_INCREMENT PRIMARY KEY, type_key VARCHAR(30) NOT NULL, name VARCHAR(60) NOT NULL,
    is_system TINYINT(1) NOT NULL DEFAULT 0, is_active TINYINT(1) NOT NULL DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP, UNIQUE KEY uq_request_type_key (type_key), UNIQUE KEY uq_request_type_name (name))`,
  // Wrong-password counts per email and per address, for the login lock.
  `CREATE TABLE IF NOT EXISTS login_attempts (
    attempt_key VARCHAR(190) PRIMARY KEY, fails INT NOT NULL DEFAULT 0, last_attempt DATETIME NULL, locked_until DATETIME NULL)`,
  // Every sign-in, right or wrong. A right one is also an open session (sid is in the token) until it expires, is signed out or is revoked.
  `CREATE TABLE IF NOT EXISTS login_history (
    id INT AUTO_INCREMENT PRIMARY KEY, sid VARCHAR(40) NULL, user_type VARCHAR(12) NULL, user_id VARCHAR(40) NULL, email VARCHAR(150) NULL,
    ip VARCHAR(60) NULL, user_agent VARCHAR(300) NULL, ok TINYINT(1) NOT NULL DEFAULT 1, reason VARCHAR(100) NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP, last_seen DATETIME NULL, expires_at DATETIME NULL, revoked_at DATETIME NULL,
    UNIQUE KEY uq_login_sid (sid), KEY ix_login_user (user_type, user_id), KEY ix_login_created (created_at))`,
  // Per-user settings: notification choices, language, dashboard widgets.
  `CREATE TABLE IF NOT EXISTS user_preferences (
    user_key VARCHAR(120) PRIMARY KEY, prefs TEXT NULL, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP)`,
];

// Public ids. These tables count their rows 1, 2, 3 ..., and that number was used in the address bar and in the API (/leave/12, /letters/7).
// Anyone can guess the next one, and it tells how many requests there are. Each of them now also has a "guid" (a random id like
// 5b1c...-...), which is what the app shows and accepts from outside. The number id stays as the table's own key inside the database,
// so nothing that points to it (messages of a ticket, the leave approval steps) has to change. Additive only: a column, a unique key, and a
// random id for the rows that have none.
const PUBLIC_ID_TABLES = ['announcements', 'employee_exits', 'letters_issued', 'help_tickets', 'leave_requests'];
async function ensurePublicIds(p: Pool): Promise<void> {
  const { randomUUID } = await import('crypto');
  for (const table of PUBLIC_ID_TABLES) {
    try {
      const [cols] = await p.query<RowDataPacket[]>("SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME IN ('id', 'guid')", [table]);
      if (!cols.some(c => c.COLUMN_NAME === 'id')) continue; // the table is not there (yet)
      if (!cols.some(c => c.COLUMN_NAME === 'guid')) {
        await p.query(`ALTER TABLE \`${table}\` ADD COLUMN guid CHAR(36) NULL`);
        console.log(`[schema] added ${table}.guid`);
      }
      const [[todo]] = await p.query<RowDataPacket[]>(`SELECT COUNT(*) AS n FROM \`${table}\` WHERE guid IS NULL`);
      if (Number(todo.n) > 0) {
        // one random id per row; done here and not with UUID() in SQL, which some servers refuse to run in an UPDATE (statement based logging)
        const [rows] = await p.query<RowDataPacket[]>(`SELECT id FROM \`${table}\` WHERE guid IS NULL`);
        for (const r of rows) await p.query(`UPDATE \`${table}\` SET guid = ? WHERE id = ? AND guid IS NULL`, [randomUUID(), r.id]);
        console.log(`[schema] gave ${rows.length} ${table} row(s) a guid`);
      }
      const [[ix]] = await p.query<RowDataPacket[]>("SELECT COUNT(*) AS n FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = 'uq_guid'", [table]);
      if (Number(ix.n) === 0) await p.query(`ALTER TABLE \`${table}\` ADD UNIQUE KEY uq_guid (guid)`);
    } catch (e: any) { console.error(`[schema] could not set up the guid of ${table}:`, e?.message || e); }
  }
}

// HR and HR Staff used to be built-in roles. They are now ordinary roles made on the Roles page, so who may do what is the
// administrator's choice. Accounts that still have the old built-in role are moved to a role of the same name. The role keeps the
// same menu access as before (access_level), and the permissions saved on each account stay as they were.
async function moveBuiltInRolesToRoles(p: Pool): Promise<void> {
  try {
    const [t] = await p.query<RowDataPacket[]>("SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'system_roles' AND COLUMN_NAME = 'access_level'");
    if (t.length === 0) return;
    const { randomUUID } = await import('crypto');
    for (const [old, name, level] of [['HR', 'HR', 'HR'], ['HR_STAFF', 'HR Staff', 'HR_STAFF']] as const) {
      const [users] = await p.query<RowDataPacket[]>('SELECT id FROM hr_admins WHERE UPPER(role) = ?', [old]);
      if (users.length === 0) continue;
      const [ex] = await p.query<RowDataPacket[]>('SELECT id FROM system_roles WHERE LOWER(name) = LOWER(?)', [name]);
      let roleId = ex[0]?.id as string | undefined;
      if (!roleId) {
        roleId = randomUUID();
        await p.query('INSERT INTO system_roles (id, name, description, permissions, access_level) VALUES (?,?,?,?,?)', [roleId, name, old === 'HR' ? 'The HR team. What each person may do is also set under Permissions.' : 'Limited HR work. What each person may do is also set under Permissions.', '{}', level]);
      }
      await p.query('UPDATE hr_admins SET role = ? WHERE UPPER(role) = ?', [roleId, old]);
      console.log(`[schema] ${users.length} account(s) with the old built-in role ${old} now have the role "${name}"`);
    }
  } catch (e: any) { console.error('[schema] could not move the built-in roles:', e?.message || e); }
}

// Several companies in one HRMS. companies.id is a GUID and company_id (CHAR(36)) on the tables below holds it. Everything that
// exists today belongs to the first company, made here from the company settings, so a single-company install keeps working as before.
// Which companies a login may use is in user_companies; the Admin (and a login with all_companies_access) may use all of them.
const COMPANY_TABLES = DIRECT_TABLES;
// Compares two text columns of older tables. On some servers those tables have different text rules (collations), and a
// plain "a = b" then fails with "Illegal mix of collations".
export const sameText = (a: string, b: string) => `CONVERT(${a} USING utf8mb4) COLLATE utf8mb4_general_ci = CONVERT(${b} USING utf8mb4) COLLATE utf8mb4_general_ci`;

async function ensureCompanies(p: Pool): Promise<void> {
  try {
    const { randomUUID } = await import('crypto');
    let [cos] = await p.query<RowDataPacket[]>('SELECT id FROM companies ORDER BY sort_order, created_at LIMIT 1');
    let firstId = cos[0]?.id as string | undefined;
    if (!firstId) {
      firstId = randomUUID();
      const [cs] = await p.query<RowDataPacket[]>('SELECT company_name FROM company_settings LIMIT 1').catch(() => [[]] as any);
      await p.query('INSERT INTO companies (id, name, is_active, created_at) VALUES (?,?,1,NOW())', [firstId, String(cs?.[0]?.company_name || '').trim() || 'My Company']);
      console.log('[schema] made the first company');
    }
    setDefaultCompany(firstId);
    for (const t of COMPANY_TABLES) {
      const [c] = await p.query<RowDataPacket[]>("SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = 'company_id'", [t]);
      const [tb] = await p.query<RowDataPacket[]>("SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?", [t]);
      if (tb.length === 0) continue;
      if (c.length === 0) {
        await p.query(`ALTER TABLE \`${t}\` ADD COLUMN company_id CHAR(36) NULL, ADD KEY idx_company (company_id)`);
        console.log(`[schema] added ${t}.company_id`);
      }
      // the admin logins stay empty (all companies); everything else belongs to the first company until it is moved
      await p.query(`UPDATE \`${t}\` SET company_id = ? WHERE company_id IS NULL`, [firstId]);
    }
    // what has to be unique now has to be unique within a company
    const perCompany: [string, string, string[]][] = [['asset_types', 'uq_asset_type', ['name']], ['assets', 'uq_asset_tag', ['asset_tag']], ['correction_types', 'uq_corr_type_name', ['name']], ['holidays', 'uq_holiday_date', ['holiday_date']], ['leave_types', 'uq_leave_type', ['name']],
      ['statutory_rules', 'uq_stat_code', ['code']], ['request_types', 'uq_request_type_key', ['type_key']], ['request_types', 'uq_request_type_name', ['name']],
      ['el_frequencies', 'uq_el_frequency', ['name']], ['status_master', 'uq_status', ['group_key', 'code']], ['template_categories', 'uq_template_category', ['name']]];
    for (const [t, ix, cols] of perCompany) {
      const [cur] = await p.query<RowDataPacket[]>("SELECT GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) c FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?", [t, ix]);
      if (cur[0]?.c && !String(cur[0].c).includes('company_id')) {
        await p.query(`ALTER TABLE \`${t}\` DROP INDEX \`${ix}\`, ADD UNIQUE KEY \`${ix}\` (company_id, ${cols.join(', ')})`);
        console.log(`[schema] ${t}.${ix} is now unique within a company`);
      }
    }
    // system_settings: shared application settings keep an empty company; business settings are one set per company
    const [sc] = await p.query<RowDataPacket[]>("SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'system_settings' AND COLUMN_NAME = 'company_id'");
    if (sc.length === 0) {
      await p.query("ALTER TABLE system_settings ADD COLUMN company_id CHAR(36) NOT NULL DEFAULT ''");
      await p.query(`UPDATE system_settings SET company_id = ? WHERE company_id = '' AND NOT (${GLOBAL_SETTING_SQL})`, [firstId]);
      await p.query('ALTER TABLE system_settings DROP INDEX setting_key, ADD UNIQUE KEY uq_company_key (company_id, setting_key)');
      console.log('[schema] system_settings is now kept per company');
    }
    // a company that has no settings of its own yet starts from the first company's (not its logins, mail account or sign-offs)
    const [others] = await p.query<RowDataPacket[]>("SELECT c.id FROM companies c WHERE c.id <> ? AND NOT EXISTS (SELECT 1 FROM system_settings s WHERE s.company_id = c.id)", [firstId]);
    for (const o of others) await p.query(
      `INSERT INTO system_settings (company_id, setting_key, setting_value, updated_on) SELECT ?, setting_key, setting_value, NOW() FROM system_settings WHERE company_id = ?
         AND setting_key NOT LIKE 'teamoffice\\_%' AND setting_key NOT LIKE 'requests\\_mail\\_%' AND setting_key NOT LIKE 'attendance\\_last\\_%' AND setting_key NOT LIKE 'payslip\\_auto\\_draft\\_done%' AND setting_key NOT LIKE '%signature%' AND setting_key NOT LIKE 'last\\_%'`, [o.id, firstId]);
    // these two are keyed by company as well (each company has its own letter templates and letterhead)
    for (const [t, keyCol] of [['letter_templates', 'letter_type'], ['letterhead_settings', 'id']]) {
      const [pk] = await p.query<RowDataPacket[]>("SELECT GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) c FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = 'PRIMARY'", [t]);
      if (pk[0]?.c && !String(pk[0].c).includes('company_id')) {
        await p.query(`ALTER TABLE \`${t}\` MODIFY company_id CHAR(36) NOT NULL, DROP PRIMARY KEY, ADD PRIMARY KEY (company_id, ${keyCol})`);
        console.log(`[schema] ${t} is now keyed by company`);
      }
    }
    // an admin login that has no company yet (and is not the Admin) works in the first company, as before
    await p.query(`INSERT INTO user_companies (user_id, company_id, is_default) SELECT h.id, ?, 1 FROM hr_admins h WHERE UPPER(h.role) <> 'ADMIN' AND h.all_companies_access = 0 AND NOT EXISTS (SELECT 1 FROM user_companies u WHERE ${sameText('u.user_id', 'h.id')})`, [firstId]);
  } catch (e: any) { console.error('[schema] could not set up companies:', e?.message || e); }
}

async function syncSchema(p: Pool): Promise<void> {
  try {
    for (const [table, cols] of Object.entries(REQUIRED_COLUMNS)) {
      const [rows] = await p.query<RowDataPacket[]>(
        'SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?', [table]
      );
      if (rows.length === 0) continue; // table itself does not exist - not ours to create
      const have = new Set(rows.map(r => r.COLUMN_NAME));
      for (const [col, def] of Object.entries(cols)) {
        if (have.has(col)) continue;
        try {
          await p.query(`ALTER TABLE \`${table}\` ADD COLUMN \`${col}\` ${def}`);
          console.log(`[schema] added ${table}.${col}`);
        } catch (e: any) { console.error(`[schema] could not add ${table}.${col}:`, e?.message || e); }
      }
    }
    for (const ddl of REQUIRED_TABLES) {
      try { await p.query(ddl); }
      catch (e: any) { console.error('[schema] could not create table:', e?.message || e); }
    }
    // Tables made here get the database's default text rules, which can differ from the older tables (employees ...). Joining
    // two tables with different rules fails with "Illegal mix of collations" and the page shows nothing. Bring the tables made
    // here to the same rules as employees; the data stays as it is.
    try {
      const [emp] = await p.query<RowDataPacket[]>("SELECT TABLE_COLLATION AS c FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'employees'");
      const target = String(emp[0]?.c || '');
      if (/^[a-z0-9_]+$/i.test(target)) {
        const charset = target.split('_')[0];
        const ours = REQUIRED_TABLES.map(d => (d.match(/CREATE TABLE IF NOT EXISTS (\w+)/) || [])[1]).filter(Boolean);
        const [have] = await p.query<RowDataPacket[]>('SELECT TABLE_NAME AS t, TABLE_COLLATION AS c FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()');
        for (const row of have) {
          if (!ours.includes(row.t) || !row.c || row.c === target) continue;
          try {
            await p.query(`ALTER TABLE \`${row.t}\` CONVERT TO CHARACTER SET ${charset} COLLATE ${target}`);
            console.log(`[schema] ${row.t} now uses ${target}`);
          } catch (e: any) { console.error(`[schema] could not change the text rules of ${row.t}:`, e?.message || e); }
        }
      }
    } catch (e: any) { console.error('[schema] text rules check skipped:', e?.message || e); }
    // More than one email per person: the old rule allowed a single row per person, now it is one row per address.
    try {
      const [ix] = await p.query<RowDataPacket[]>("SELECT COUNT(*) AS n FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user_email_accounts' AND INDEX_NAME = 'uq_user'");
      if (Number(ix[0]?.n) > 0) {
        await p.query('ALTER TABLE user_email_accounts DROP INDEX uq_user');
        await p.query('ALTER TABLE user_email_accounts ADD UNIQUE KEY uq_user_email (user_id, user_type, sender_email)');
        console.log('[schema] user_email_accounts now allows several emails per person');
      }
      await p.query("UPDATE user_email_accounts a SET is_default = 1 WHERE is_default = 0 AND NOT EXISTS (SELECT 1 FROM (SELECT user_id, user_type FROM user_email_accounts WHERE is_default = 1) d WHERE d.user_id = a.user_id AND d.user_type = a.user_type)");
    } catch (e: any) { console.error('[schema] could not update user_email_accounts:', e?.message || e); }
    // notifications.user_id was a number, but people (employees, managers, HR) are identified by a text id, so every
    // notification meant for one person failed to save. Make it text; existing numbers are kept.
    try {
      const [t] = await p.query<RowDataPacket[]>("SELECT DATA_TYPE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'notifications' AND COLUMN_NAME = 'user_id'");
      if (t[0] && /int/i.test(String(t[0].DATA_TYPE))) {
        await p.query('ALTER TABLE notifications MODIFY COLUMN user_id VARCHAR(36) NULL');
        console.log('[schema] notifications.user_id is now text');
      }
    } catch (e: any) { console.error('[schema] could not change notifications.user_id:', e?.message || e); }
    await ensurePublicIds(p);
    await moveBuiltInRolesToRoles(p);
    await ensureCompanies(p);
  } catch (e: any) {
    console.error('[schema] check skipped:', e?.message || e);
  }
}

export async function getPool(): Promise<Pool> {
  if (!pool) {
    if (!process.env.MYSQL_PASSWORD) {
      throw new Error('MYSQL_PASSWORD environment variable is not set');
    }
    // During development every hot reload re-runs this module. Reusing one pool (kept on globalThis) stops each reload
    // from opening another set of connections until MySQL says "Too many connections".
    pool = (globalThis as any).__hrmPool || null;
    if (!pool) pool = mysql.createPool({
      host: process.env.MYSQL_HOST || 'localhost',
      user: process.env.MYSQL_USER || 'root',
      password: process.env.MYSQL_PASSWORD,
      database: process.env.MYSQL_DB || 'HR',
      waitForConnections: true,
      connectionLimit: 20,
      queueLimit: 0,
      enableKeepAlive: true,
      keepAliveInitialDelay: 0,
    });
    (globalThis as any).__hrmPool = pool;
    schemaReady = syncSchema(pool);
  }
  if (schemaReady) await schemaReady;
  return pool;
}

export async function query<T extends RowDataPacket[] = any>(sql: string, params?: any[]): Promise<T> {
  const p = await getPool();
  const [rows] = await p.execute<T>(scopeSql(sql, params).sql, params || []);
  return rows;
}

export async function execute(sql: string, params?: any[]): Promise<ResultSetHeader> {
  const p = await getPool();
  const sc = scopeSql(sql, params);
  const [result] = await p.execute<ResultSetHeader>(sc.sql, params || []);
  // an insert in a form that could not carry the company: the new row is given it now
  if (sc.insertInto) await p.query(`UPDATE IGNORE \`${sc.insertInto}\` SET company_id = ? WHERE company_id IS NULL`, [scopeCompany() || (globalThis as any).__hrmDefaultCompany]).catch(() => {});
  return result;
}

// Runs fn while holding a MySQL named lock, so two requests doing the same thing (for example making the payslip of one month) cannot overlap.
// The lock belongs to one connection that is kept until fn ends. Returns { locked: false } when the lock could not be had within waitSeconds.
export async function withNamedLock<T>(name: string, waitSeconds: number, fn: () => Promise<T>): Promise<{ locked: boolean; value?: T }> {
  const p = await getPool();
  const conn = await p.getConnection();
  try {
    const [rows] = await conn.query<RowDataPacket[]>('SELECT GET_LOCK(?, ?) AS got', [name.slice(0, 60), waitSeconds]);
    if (Number(rows[0]?.got) !== 1) return { locked: false };
    try { return { locked: true, value: await fn() }; }
    finally { await conn.query('SELECT RELEASE_LOCK(?)', [name.slice(0, 60)]).catch(() => { }); }
  } finally { conn.release(); }
}

export async function getConnection() {
  const p = await getPool();
  return p.getConnection();
}
