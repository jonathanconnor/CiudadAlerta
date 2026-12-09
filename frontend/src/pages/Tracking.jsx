import React, { useEffect, useState } from 'react';
import { api } from '../api.js';
import { Alert, fmtDate } from '../components/ui.jsx';
import { StatusChip, typeIcon, useOpsMeta } from '../ops.jsx';
import { navigate } from '../router.jsx';
import CitizenShell from './CitizenShell.jsx';

// Pantallas 07 (detalle) y 13 (seguimiento) del prototipo — HU-2.2
export default function Tracking({ id, isNew }) {
  const meta = useOpsMeta();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!id) return setError('Falta el código del reporte.');
    api.get(`/reports/${encodeURIComponent(id)}`).then(setData).catch((e) => setError(e.message));
  }, [id]);

  async function promoteDraft() {
    setBusy(true);
    setError('');
    try {
      const updated = await api.post(`/reports/${encodeURIComponent(id)}/transitions`, { to: 'reportado' });
      const newCode = updated.report.code;
      navigate(`/seguimiento?id=${newCode}&nuevo=1`);
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  }

  const r = data?.report;
  const happyPath = ['reportado', 'validado', 'en_revision', 'en_proceso', 'resuelto'];
  const reached = new Set(data?.history.map((h) => h.toStatus));
  const upcoming = r && !['resuelto', 'rechazado', 'borrador'].includes(r.status)
    ? happyPath.slice(happyPath.indexOf(r.status) + 1).filter((s) => !reached.has(s))
    : [];
  const label = (k) => meta?.statuses.find((s) => s.key === k)?.label ?? k;

  return (
    <CitizenShell path="/seguimiento" title="Seguimiento" subtitle={r ? `Reporte #${r.code}` : ''} back="/reportes">
      <Alert kind="ok">
        {isNew && r
          ? r.status === 'borrador'
            ? `Guardado como borrador (#${r.code}). Se creará oficialmente cuando lo envíes o sea validado.`
            : `¡Listo! Tu reporte quedó registrado con el código #${r.code}.`
          : ''}
      </Alert>
      <Alert>{error}</Alert>
      {r && (
        <div className="stack">
          <div className="card stack">
            <div className="row-between">
              <b style={{ fontSize: 17, lineHeight: 1.35 }}>{typeIcon(r.typeCode)} {r.title}</b>
            </div>
            <div><StatusChip report={r} /></div>

            {r.photoUrl && (
              <a href={r.photoUrl} target="_blank" rel="noreferrer" title="Ver fotografía en tamaño completo">
                <img src={r.photoUrl} alt={r.title} className="report-detail-photo" />
              </a>
            )}

            <dl className="review review-stacked">
              <dt>Categoría</dt><dd>{r.typeName}</dd>
              <dt>Ubicación</dt><dd>{r.location}</dd>
              <dt>Descripción</dt><dd style={{ lineHeight: 1.55 }}>{r.description}</dd>
              <dt>Autor</dt><dd>{r.createdBy.name}</dd>
              <dt>Fecha</dt><dd>{fmtDate(r.createdAt)}</dd>
              {!r.closedAt && r.status !== 'borrador' && <><dt>Fecha límite de atención</dt><dd>{fmtDate(r.dueAt)}</dd></>}
            </dl>

            {r.status === 'borrador' && (
              <button className="btn block" disabled={busy} onClick={promoteDraft}>
                {busy ? 'Creando reporte oficial…' : 'Validar y crear reporte oficial ahora'}
              </button>
            )}
          </div>

          <div className="section-title">Historial de actualizaciones</div>
          <ol className="timeline card">
            {data.history.map((h, i) => (
              <li key={i} className={`done ${h.toStatus === 'rechazado' ? 'bad' : ''}`}>
                <b>{i === 0 ? (h.toStatus === 'borrador' ? 'Borrador guardado' : 'Reporte publicado') : h.label}</b>
                <small className="muted">{fmtDate(h.createdAt)}</small>
                {h.reason && <small>Motivo: {h.reason}</small>}
              </li>
            ))}
            {upcoming.map((s) => (
              <li key={s} className="pending"><b>{label(s)}</b><small className="muted">Pendiente</small></li>
            ))}
          </ol>
        </div>
      )}
    </CitizenShell>
  );
}