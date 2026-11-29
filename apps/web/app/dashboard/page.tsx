"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { api, ApiError, type AuditRow, type Branch, type Me } from "@/lib/api";

export default function Dashboard() {
  const router = useRouter();
  const [me, setMe] = useState<Me | null>(null);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [audit, setAudit] = useState<AuditRow[] | null>(null);
  const [chain, setChain] = useState<{ checked: number; brokenAt: number | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pendingKey, setPendingKey] = useState(() => crypto.randomUUID());

  const load = useCallback(async () => {
    try {
      const who = await api<Me>("/auth/me");
      setMe(who);
      setBranches(await api<Branch[]>("/branches"));
      if (who.permissions.includes("audit.view")) {
        setAudit(await api<AuditRow[]>("/audit-logs?limit=10"));
        setChain(await api("/audit-logs/verify"));
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) router.replace("/login");
      else setError(err instanceof Error ? err.message : "Something went wrong");
    }
  }, [router]);

  useEffect(() => {
    void load();
  }, [load]);

  async function addBranch(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const formEl = e.currentTarget;
    const form = new FormData(formEl);
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const b = await api<Branch & { replayed: boolean }>("/branches", {
        method: "POST",
        idempotencyKey: pendingKey,
        body: JSON.stringify({
          code: String(form.get("code") ?? "").trim().toUpperCase(),
          name: String(form.get("name") ?? "").trim(),
        }),
      });
      setNotice(`Branch ${b.code} — ${b.name} created`);
      setPendingKey(crypto.randomUUID()); // a new key only after success, so retries are safe
      formEl.reset();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create branch");
    } finally {
      setBusy(false);
    }
  }

  async function logout() {
    await api("/auth/logout", { method: "POST" }).catch(() => undefined);
    router.replace("/login");
  }

  if (!me) {
    return <main style={{ padding: 32 }} className="muted">{error ?? "Loading…"}</main>;
  }

  const canManage = me.permissions.includes("branches.manage");

  return (
    <main style={{ maxWidth: 1080, margin: "0 auto", padding: "24px 24px 64px" }} className="stack">
      <header className="row" style={{ justifyContent: "space-between" }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/kyapta-logo.png" alt="Kyapta Solutions" style={{ height: 52 }} />
        <div className="row">
          <div style={{ textAlign: "right" }}>
            <div style={{ fontWeight: 600 }}>{me.user.fullName}</div>
            <div className="muted">{me.roles.map((r) => r.name).join(", ")}</div>
          </div>
          <button className="secondary" onClick={logout}>Sign out</button>
        </div>
      </header>

      <section className="card row" style={{ justifyContent: "space-between", flexWrap: "wrap" }}>
        <div>
          <h1 style={{ fontSize: 24 }}>{me.tenant.name}</h1>
          <div className="muted">
            Business code <code>{me.tenant.slug}</code>
            {me.tenant.kraPin && <> · KRA PIN <code>{me.tenant.kraPin}</code></>}
            {me.tenant.vatRegistered && <> · VAT registered</>}
          </div>
        </div>
        <span className="pill">{me.tenant.status}</span>
      </section>

      {error && <div className="alert error" role="alert">{error}</div>}
      {notice && <div className="alert ok">{notice}</div>}

      <div style={{ display: "grid", gridTemplateColumns: "minmax(0,1.4fr) minmax(0,1fr)", gap: 16 }}>
        <section className="card stack">
          <h3>Branches</h3>
          <table>
            <thead><tr><th>Code</th><th>Name</th><th>Created</th></tr></thead>
            <tbody>
              {branches.map((b) => (
                <tr key={b.id}>
                  <td><code>{b.code}</code></td>
                  <td>{b.name}</td>
                  <td className="muted">{new Date(b.createdAt).toLocaleDateString("en-KE")}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {canManage && (
            <form className="row" onSubmit={addBranch} style={{ alignItems: "flex-end", flexWrap: "wrap" }}>
              <label style={{ width: 110 }}>Code<input name="code" placeholder="WL" required pattern="[A-Za-z0-9]{2,8}" /></label>
              <label style={{ flex: 1, minWidth: 180 }}>Name<input name="name" placeholder="Westlands" required minLength={2} /></label>
              <button type="submit" disabled={busy}>{busy ? "Saving…" : "Add branch"}</button>
            </form>
          )}
        </section>

        <section className="card stack">
          <h3>Your permissions</h3>
          <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
            {me.permissions.map((p) => <span key={p} className="pill">{p}</span>)}
          </div>
        </section>
      </div>

      {audit && (
        <section className="card stack">
          <div className="row" style={{ justifyContent: "space-between" }}>
            <h3>Audit log</h3>
            {chain && (
              <span className={`alert ${chain.brokenAt === null ? "ok" : "error"}`} style={{ padding: "4px 10px" }}>
                {chain.brokenAt === null
                  ? `Hash chain intact · ${chain.checked} entries verified`
                  : `Tampering detected at entry ${chain.brokenAt}`}
              </span>
            )}
          </div>
          <table>
            <thead><tr><th>#</th><th>When</th><th>Action</th><th>Record</th></tr></thead>
            <tbody>
              {audit.map((a) => (
                <tr key={a.seq}>
                  <td>{a.seq}</td>
                  <td className="muted">{new Date(a.occurredAt).toLocaleString("en-KE")}</td>
                  <td><code>{a.action}</code></td>
                  <td className="muted">{a.entityType}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </main>
  );
}
