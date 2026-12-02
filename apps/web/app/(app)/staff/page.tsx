"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, ApiError, fieldErrors, type Branch, type Role, type StaffMember } from "@/lib/api";
import { useMe } from "@/components/app-shell";

/**
 * Staff page: who works here, what they can do, and where.
 * All rules (no self-disable, last Owner, no handing out more power than you
 * have) are enforced by the API; this page only shows the result clearly.
 */
export default function StaffPage() {
  const { me, can } = useMe();
  const [staff, setStaff] = useState<StaffMember[] | null>(null);
  const [roles, setRoles] = useState<Role[]>([]);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [panel, setPanel] = useState<{ mode: "add" } | { mode: "edit"; person: StaffMember } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [s, r, b] = await Promise.all([
        api<StaffMember[]>("/users"),
        api<Role[]>("/roles"),
        api<Branch[]>("/branches"),
      ]);
      setStaff(s);
      setRoles(r);
      setBranches(b);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load staff");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function done(message: string) {
    setPanel(null);
    setNotice(message);
    await load();
  }

  if (!can("users.manage")) {
    return <div className="alert error">You do not have permission to manage staff.</div>;
  }

  const active = staff?.filter((s) => s.status === "ACTIVE").length ?? 0;

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Staff</h1>
          <p className="muted">{staff ? `${active} active · ${staff.length} total` : "Loading…"}</p>
        </div>
        <button onClick={() => { setPanel({ mode: "add" }); setNotice(null); }}>Add staff</button>
      </div>

      {notice && <div className="alert ok">{notice}</div>}
      {error && <div className="alert error" role="alert">{error}</div>}

      {panel?.mode === "add" && (
        <AddStaff roles={roles} branches={branches} onCancel={() => setPanel(null)}
          onDone={(p) => done(`${p.fullName} added as ${p.role?.name}`)} />
      )}
      {panel?.mode === "edit" && (
        <EditStaff key={panel.person.id} person={panel.person} isSelf={panel.person.id === me.user.id}
          roles={roles} branches={branches} onCancel={() => setPanel(null)} onDone={done} />
      )}

      <section className="card" style={{ padding: 0, overflow: "hidden" }}>
        <table>
          <thead>
            <tr><th>Name</th><th>Role</th><th>Branch</th><th>Access</th><th>Status</th><th /></tr>
          </thead>
          <tbody>
            {staff?.map((p) => (
              <tr key={p.id} className={p.status === "DISABLED" ? "dimmed" : undefined}>
                <td>
                  <div style={{ fontWeight: 600 }}>
                    {p.fullName} {p.id === me.user.id && <span className="pill">You</span>}
                  </div>
                  <div className="muted small">{p.email ?? p.phone ?? "Till only"}</div>
                </td>
                <td>{p.role?.name ?? "—"}</td>
                <td>{p.branch ? `${p.branch.code} · ${p.branch.name}` : <span className="muted">All branches</span>}</td>
                <td>
                  <div className="row wrap" style={{ gap: 4 }}>
                    {p.canSignInToBackOffice && <span className="pill">Back office</span>}
                    {p.hasPin && <span className="pill">Till PIN</span>}
                  </div>
                </td>
                <td>
                  {p.status === "DISABLED" ? <span className="pill bad">Disabled</span>
                    : p.locked ? <span className="pill warn">Locked</span>
                    : <span className="pill good">Active</span>}
                </td>
                <td style={{ textAlign: "right" }}>
                  <button className="secondary small" onClick={() => { setPanel({ mode: "edit", person: p }); setNotice(null); }}>
                    Manage
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}

//add staff

function AddStaff({ roles, branches, onCancel, onDone }: {
  roles: Role[]; branches: Branch[]; onCancel: () => void; onDone: (p: StaffMember) => void;
}) {
  const [backOffice, setBackOffice] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  // one key per form: a double-click or retry can never add the person twice
  const [key] = useState(() => crypto.randomUUID());
  const assignable = roles.filter((r) => r.assignable);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const text = (name: string) => String(f.get(name) ?? "").trim() || undefined;
    setBusy(true);
    setErrors({});
    try {
      const person = await api<StaffMember>("/users", {
        method: "POST",
        idempotencyKey: key,
        body: JSON.stringify({
          fullName: text("fullName"),
          phone: text("phone"),
          roleId: text("roleId"),
          branchId: text("branchId") ?? null,
          pin: text("pin"),
          email: backOffice ? text("email") : undefined,
          password: backOffice ? text("password") : undefined,
        }),
      });
      onDone(person);
    } catch (err) {
      const fe = fieldErrors(err);
      setErrors(Object.keys(fe).length ? fe : { form: err instanceof Error ? err.message : "Could not add staff" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card stack" onSubmit={submit}>
      <h3>Add staff</h3>
      <div className="form-grid">
        <Field label="Full name" error={errors.fullName}><input name="fullName" required autoFocus /></Field>
        <Field label="Phone (optional)" error={errors.phone}><input name="phone" placeholder="0712 345 678" /></Field>
        <Field label="Role" error={errors.roleId}>
          <select name="roleId" required defaultValue="">
            <option value="" disabled>Choose a role</option>
            {assignable.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
        </Field>
        <Field label="Branch" error={errors.branchId}>
          <select name="branchId" defaultValue="">
            <option value="">All branches</option>
            {branches.map((b) => <option key={b.id} value={b.id}>{b.code} · {b.name}</option>)}
          </select>
        </Field>
        <Field label="Till PIN (4 digits)" error={errors.pin}>
          <input name="pin" inputMode="numeric" pattern="\d{4}" maxLength={4} placeholder="Optional" autoComplete="off" />
        </Field>
      </div>

      <label className="check">
        <input type="checkbox" checked={backOffice} onChange={(e) => setBackOffice(e.target.checked)} />
        Can sign in to the back office (needs email and password)
      </label>
      {backOffice && (
        <div className="form-grid">
          <Field label="Email" error={errors.email}><input name="email" type="email" required autoComplete="off" /></Field>
          <Field label="Temporary password (10+ characters)" error={errors.password}>
            <input name="password" type="password" minLength={10} required autoComplete="new-password" />
          </Field>
        </div>
      )}

      {errors.form && <div className="alert error">{errors.form}</div>}
      <div className="row">
        <button type="submit" disabled={busy}>{busy ? "Adding…" : "Add staff"}</button>
        <button type="button" className="secondary" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

//manage staff

function EditStaff({ person, isSelf, roles, branches, onCancel, onDone }: {
  person: StaffMember; isSelf: boolean; roles: Role[]; branches: Branch[];
  onCancel: () => void; onDone: (message: string) => Promise<void>;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(action: () => Promise<unknown>, message: string) {
    setBusy(true);
    setError(null);
    try {
      await action();
      await onDone(message);
    } catch (err) {
      const fe = fieldErrors(err);
      setError(Object.values(fe)[0] ?? (err instanceof ApiError ? err.message : "Something went wrong"));
    } finally {
      setBusy(false);
    }
  }

  function saveDetails(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const body: Record<string, unknown> = {};
    const roleId = String(f.get("roleId"));
    const branchId = String(f.get("branchId")) || null;
    if (roleId !== person.role?.id) body.roleId = roleId;
    if (branchId !== (person.branch?.id ?? null)) body.branchId = branchId;
    if (Object.keys(body).length === 0) return void onCancel();
    void run(() => api(`/users/${person.id}`, { method: "PATCH", body: JSON.stringify(body) }), `${person.fullName} updated`);
  }

  function resetPin(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const pin = String(new FormData(e.currentTarget).get("pin"));
    void run(() => api(`/users/${person.id}/pin`, { method: "POST", body: JSON.stringify({ pin }) }), `New PIN set for ${person.fullName}`);
  }

  function resetPassword(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const password = String(new FormData(e.currentTarget).get("password"));
    void run(() => api(`/users/${person.id}/password`, { method: "POST", body: JSON.stringify({ password }) }),
      `New password set for ${person.fullName}. They have been signed out.`);
  }

  const disabling = person.status === "ACTIVE";
  const toggleStatus = () => run(
    () => api(`/users/${person.id}`, { method: "PATCH", body: JSON.stringify({ status: disabling ? "DISABLED" : "ACTIVE" }) }),
    disabling ? `${person.fullName} disabled and signed out` : `${person.fullName} enabled`,
  );

  return (
    <section className="card stack">
      <div className="row" style={{ justifyContent: "space-between" }}>
        <h3>Manage {person.fullName}</h3>
        <button className="secondary small" onClick={onCancel}>Close</button>
      </div>
      {error && <div className="alert error" role="alert">{error}</div>}

      <form className="row wrap" onSubmit={saveDetails} style={{ alignItems: "flex-end" }}>
        <Field label="Role">
          <select name="roleId" defaultValue={person.role?.id} disabled={isSelf}>
            {roles.map((r) => <option key={r.id} value={r.id} disabled={!r.assignable}>{r.name}</option>)}
          </select>
        </Field>
        <Field label="Branch">
          <select name="branchId" defaultValue={person.branch?.id ?? ""}>
            <option value="">All branches</option>
            {branches.map((b) => <option key={b.id} value={b.id}>{b.code} · {b.name}</option>)}
          </select>
        </Field>
        <button type="submit" disabled={busy}>Save</button>
      </form>
      {isSelf && <p className="muted small">You can't change your own role or disable yourself. Ask another Owner.</p>}

      <div className="grid-2">
        <form className="row" onSubmit={resetPin} style={{ alignItems: "flex-end" }}>
          <Field label={person.hasPin ? "New till PIN" : "Set a till PIN"}>
            <input name="pin" inputMode="numeric" pattern="\d{4}" maxLength={4} required autoComplete="off" />
          </Field>
          <button type="submit" className="secondary" disabled={busy}>{person.hasPin ? "Reset PIN" : "Set PIN"}</button>
        </form>
        {person.email && (
          <form className="row" onSubmit={resetPassword} style={{ alignItems: "flex-end" }}>
            <Field label="New password">
              <input name="password" type="password" minLength={10} required autoComplete="new-password" />
            </Field>
            <button type="submit" className="secondary" disabled={busy}>Reset password</button>
          </form>
        )}
      </div>

      {!isSelf && (
        <div>
          <button className={disabling ? "danger" : ""} onClick={toggleStatus} disabled={busy}>
            {disabling ? "Disable and sign out" : "Enable"}
          </button>
        </div>
      )}
    </section>
  );
}

function Field({ label, error, children }: { label: string; error?: string; children: React.ReactNode }) {
  return (
    <label>
      {label}
      {children}
      {error && <span className="field-error">{error}</span>}
    </label>
  );
}