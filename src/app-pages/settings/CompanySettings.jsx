import React, { useState, useEffect } from 'react';
import Swal from 'sweetalert2';
import { API, auth, SettingsCard, FormField, SaveButton } from './shared';

export default function CompanySettings({ saving, setSaving }) {
  const [form, setForm] = useState({ company_name: '', company_website: '', company_email: '', company_phone: '', company_address: '', office_address: '', hr_contact_name: '', hr_contact_phone: '' });
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetch(`${API}/settings/company`, { headers: auth() }).then(r => r.json()).then(d => { if (d && d.company_name !== undefined) setForm(d); }).finally(() => setLoading(false));
  }, []);

  const save = async () => {
    setSaving(true);
    try {
      const res = await fetch(`${API}/settings/company`, { method: 'POST', headers: { ...auth(), 'Content-Type': 'application/json' }, body: JSON.stringify(form) });
      const d = await res.json();
      if (!res.ok) throw new Error(d.detail || 'Save failed');
      Swal.fire({ icon: 'success', title: 'Saved!', text: 'Company settings updated.', timer: 1500, showConfirmButton: false });
    } catch (e) {
      Swal.fire({ icon: 'error', title: 'Error', text: e.message });
    } finally { setSaving(false); }
  };

  if (loading) return <div className="p-4 text-center">Loading...</div>;

  return (
    <SettingsCard title="Company Settings" desc="Manage your organization details">
      <div className="settings-grid">
        <FormField label="Company Name">
          <input className="settings-input" value={form.company_name || ''} onChange={e => setForm(f => ({ ...f, company_name: e.target.value }))} />
        </FormField>
        <FormField label="Company Logo">
          <input type="file" className="settings-input" accept="image/*" onChange={e => {
            const file = e.target.files[0];
            if (file) {
              const reader = new FileReader();
              reader.onloadend = () => setForm(f => ({ ...f, company_logo: reader.result }));
              reader.readAsDataURL(file);
            }
          }} />
          {form.company_logo && <div style={{marginTop: '10px'}}><img src={form.company_logo} alt="Logo preview" style={{maxHeight: '40px', borderRadius: '4px'}} /></div>}
        </FormField>
        <FormField label="Company Website">
          <input className="settings-input" value={form.company_website || ''} onChange={e => setForm(f => ({ ...f, company_website: e.target.value }))} />
        </FormField>
        <FormField label="Company Email">
          <input className="settings-input" value={form.company_email || ''} onChange={e => setForm(f => ({ ...f, company_email: e.target.value }))} />
        </FormField>
        <FormField label="Company Phone">
          <input className="settings-input" value={form.company_phone || ''} onChange={e => setForm(f => ({ ...f, company_phone: e.target.value }))} />
        </FormField>
        <FormField label="Company Address" fullWidth>
          <textarea className="settings-input" rows={3} value={form.company_address || ''} onChange={e => setForm(f => ({ ...f, company_address: e.target.value }))} />
          <div style={{ fontSize: 12, color: '#64748b', marginTop: 4 }}>The registered or postal address. Letters use it as {'{{company_address}}'}.</div>
        </FormField>
        <FormField label="HR Contact Name">
          <input className="settings-input" value={form.hr_contact_name || ''} onChange={e => setForm(f => ({ ...f, hr_contact_name: e.target.value }))} placeholder="Who an employee can contact in HR" />
          <div style={{ fontSize: 12, color: '#64748b', marginTop: 4 }}>Filled into the letters as {'{{hr_contact_name}}'}, so it is not typed for each letter.</div>
        </FormField>
        <FormField label="HR Contact Phone">
          <input className="settings-input" value={form.hr_contact_phone || ''} onChange={e => setForm(f => ({ ...f, hr_contact_phone: e.target.value }))} />
          <div style={{ fontSize: 12, color: '#64748b', marginTop: 4 }}>Filled into the letters as {'{{hr_contact_phone}}'}.</div>
        </FormField>
        <FormField label="Office Address" fullWidth>
          <textarea className="settings-input" rows={3} value={form.office_address || ''} onChange={e => setForm(f => ({ ...f, office_address: e.target.value }))} placeholder="Where the employees work, if it is different from the company address" />
          <div style={{ fontSize: 12, color: '#64748b', marginTop: 4 }}>Letters use it as {'{{office_address}}'}. Add your own words for letters under Letters &gt; Letter words, or from the text of a letter.</div>
        </FormField>
      </div>
      <div className="settings-actions"><SaveButton onClick={save} saving={saving} /></div>
    </SettingsCard>
  );
}
