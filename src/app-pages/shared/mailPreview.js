import Swal from 'sweetalert2';

// Every mail the system sends on its own is shown first: who it goes to, the subject and the text as it will be received.
// It is sent only after "Send" is pressed. confirmMail resolves true when it was confirmed.
//   to        the address(es)
//   subject   the subject line
//   html      the body (HTML, or plain text with new lines)
//   note      a line of explanation under the heading (optional)
const esc = (t) => String(t == null ? '' : t).replace(/&/g, '&amp;').replace(/</g, '&lt;');
const hasHtml = (s) => /<\/?(p|div|br|table|ul|ol|li|h[1-6]|a|b|strong|span|img)\b/i.test(String(s || ''));

export async function confirmMail({ to, subject, html, note, ok = 'Send the mail', title = 'Preview of the mail' }) {
  const body = hasHtml(html) ? String(html) : `<div style="white-space:pre-wrap">${esc(html)}</div>`;
  const r = await Swal.fire({
    title, width: 640, showCancelButton: true, confirmButtonText: ok, cancelButtonText: 'Cancel',
    html: `<div style="text-align:left;font-size:13px;color:#475569;margin-bottom:8px">${note ? `<div style="margin-bottom:6px">${esc(note)}</div>` : ''}To: <b>${esc(to)}</b><br>Subject: <b>${esc(subject)}</b></div>`
      + `<div style="text-align:left;border:1px solid #e2e8f0;border-radius:10px;padding:14px 16px;font-family:Arial,sans-serif;font-size:14px;line-height:1.6;max-height:320px;overflow:auto;background:#fff;color:#1f2937">${body}</div>`,
  });
  return !!r.isConfirmed;
}
