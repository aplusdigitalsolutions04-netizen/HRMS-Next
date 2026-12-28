import { titleCase } from './name-case';
// Shared {{placeholder}} substitution for employee-facing email templates
// (welcome/credentials emails). Used by both the approval-flow draft creator
// and the standalone draft-from-template endpoint, which had drifted into
// two separate copies of this logic before being consolidated here.
export interface EmployeeTemplateVars {
  fullName?: string;
  email?: string;
  // Omit when the real password isn't available/appropriate to reveal
  // (e.g. re-sending to an already-active employee) - defaults to masked.
  password?: string;
  empCode?: string;
  officialEmail?: string;
  officialNo?: string;
  loginUrl?: string;
  companyLogo?: string;
  companyName?: string;
  officialDetailsHtml?: string;
}

// Applied to both subject and body so a variable works the same everywhere,
// and accepts {var}, {{var}}, or {VAR} (any brace count/case) since the
// "Available Variables" panel in Template Management shows the candidate
// template convention (single brace, uppercase) right next to these.
export function fillEmployeeTemplate(rawBody: string, vars: EmployeeTemplateVars): string {
  // The value goes in through a function, so characters like $& or $$ in a password are put in exactly as they are.
  const put = (body: string, pattern: RegExp, value: string) => body.replace(pattern, () => value);
  const html = (v: string) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  let body = rawBody || '';
  body = put(body, /\{{1,2}(candidate_name|name)\}{1,2}/gi, titleCase(vars.fullName) || 'Employee');
  body = put(body, /\{{1,2}email\}{1,2}/gi, vars.email || '');
  body = put(body, /\{{1,2}password\}{1,2}/gi, vars.password != null ? html(vars.password) : '********');
  body = put(body, /\{{1,2}emp_code\}{1,2}/gi, vars.empCode || '');
  // The link may be given ready-made as <a href=...>. Where the template already puts the placeholder inside href="...",
  // only the plain address goes in, otherwise the link would break open and show as text in the mail.
  const loginUrl = vars.loginUrl || '';
  const plainUrl = (loginUrl.match(/href=["']([^"']+)["']/i) || [])[1] || loginUrl;
  body = body.replace(/(href\s*=\s*["'])\s*\{{1,2}login_url\}{1,2}/gi, (_m, pre) => pre + plainUrl);
  body = put(body, /\{{1,2}login_url\}{1,2}/gi, loginUrl);
  body = put(body, /\{{1,2}official_email\}{1,2}/gi, vars.officialEmail || '');
  body = put(body, /\{{1,2}official_no\}{1,2}/gi, vars.officialNo || '');
  body = put(body, /\{{1,2}official_details_section\}{1,2}/gi, vars.officialDetailsHtml || '');
  body = put(body, /\{{1,2}company_logo\}{1,2}/gi, vars.companyLogo || '');
  body = put(body, /\{{1,2}company_name\}{1,2}/gi, vars.companyName || '');
  return body;
}

// company_settings.company_logo is stored as a base64 data: URI (uploaded via
// a plain <input type=file> + FileReader, never written to a public path).
// That renders fine in the app itself, but most email clients - Gmail
// included - strip or refuse to load data: URI images in HTML mail as a
// spam/tracking precaution, which is why the logo shows as a broken image
// in a sent email even though it looks fine everywhere in the UI. Emailing
// it has to go through a cid-referenced inline attachment instead, which
// every mainstream client renders.
export function buildCompanyLogoEmail(rawLogo: string | undefined, altText: string): {
  html: string;
  attachment: { filename: string; contentType: string; cid: string; source: 'company_logo' } | null;
} {
  if (!rawLogo) return { html: '', attachment: null };

  const dataUriMatch = rawLogo.match(/^data:([^;]+);base64,([\s\S]+)$/);
  if (!dataUriMatch) {
    // Already a real URL (e.g. hosted elsewhere) - use it directly, no
    // attachment needed.
    return {
      html: `<img src="${rawLogo}" alt="${altText}" style="height:36px;margin-bottom:16px" />`,
      attachment: null,
    };
  }

  const [, mimeType] = dataUriMatch;
  const ext = mimeType.split('/')[1] || 'png';
  const cid = 'company-logo';
  return {
    html: `<img src="cid:${cid}" alt="${altText}" style="height:36px;margin-bottom:16px" />`,
    // Only a marker is stored with the draft / email log. The image itself is read
    // from Company Settings when the email is actually sent (see sendEmailDetailed).
    // Copying the whole base64 logo into every draft can overflow the attachments
    // column, and a cut-off value silently loses the logo.
    attachment: {
      filename: `logo.${ext}`,
      contentType: mimeType,
      cid,
      source: 'company_logo',
    },
  };
}
