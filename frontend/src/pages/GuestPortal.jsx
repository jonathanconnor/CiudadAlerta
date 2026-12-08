import React, { useEffect, useState } from 'react';
import { api, qs } from '../api.js';
import PhotoPicker from '../components/PhotoPicker.jsx';
import { Alert, Field, fmtDate } from '../components/ui.jsx';
import { useGeolocation } from '../hooks/useGeolocation.js';
import { StatusChip, typeIcon } from '../ops.jsx';
import { Link } from '../router.jsx';

const SEVERITY_STYLE = {
  Baja: { bg: '#ecfdf5', color: '#047857', border: '#a7f3d0' },
  Media: { bg: '#fffbeb', color: '#b45309', border: '#fde68a' },
  Alta: { bg: '#fff7ed', color: '#c2410c', border: '#fed7aa' },
  Crítica: { bg: '#fef2f2', color: '#b91c1c', border: '#fecaca' },
};

export default function GuestPortal() {
  const [tab, setTab] = useState('explorar'); // 'explorar' | 'nuevo' | 'rastrear'
  const [meta, setMeta] = useState(null);
  const [reports, setReports] = useState([]);
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Formulario anónimo / borrador
  const [form, setForm] = useState({ typeCode: '', title: '', description: '', location: '', photoUrl: '' });
  const [busy, setBusy] = useState(false);

  // Estado del análisis con IA
  const [aiAnalyzing, setAiAnalyzing] = useState(false);
  const [aiMeta, setAiMeta] = useState(null);

  // Estado anti-duplicados con IA
  const [checkingDup, setCheckingDup] = useState(false);
  const [dupResult, setDupResult] = useState(null);

  // Geolocalización GPS en 1 clic
  const { locating, geoError, setGeoError, detectLocation } = useGeolocation();
  const [gpsCoords, setGpsCoords] = useState(null);

  // Seguimiento público por código
  const [trackCode, setTrackCode] = useState('');
  const [tracked, setTracked] = useState(null);

  useEffect(() => {
    api.get('/public/meta').then(setMeta).catch(() => {});
  }, []);

  useEffect(() => {
    api.get(`/public/reports${qs({ q: search, typeCode: typeFilter, limit: 30 })}`)
      .then((d) => setReports(d.items))
      .catch((e) => setError(e.message));
  }, [search, typeFilter]);

  function switchTab(nextTab) {
    setError('');
    setNotice('');
    setTab(nextTab);
  }

  const set = (k) => (e) => {
    setForm({ ...form, [k]: e.target.value });
    if (k === 'location' || k === 'typeCode') {
      setDupResult(null);
      setError('');
      setGeoError('');
    }
  };

  async function runDuplicateCheck(candidate = form) {
    if (!candidate.location?.trim() || candidate.location.trim().length < 3) return null;
    setCheckingDup(true);
    try {
      const check = await api.post('/public/check-duplicates', {
        typeCode: candidate.typeCode,
        title: candidate.title,
        location: candidate.location,
        description: candidate.description,
      });
      setDupResult(check);
      return check;
    } catch {
      return null;
    } finally {
      setCheckingDup(false);
    }
  }

  async function handleUseGps() {
    setError('');
    setDupResult(null);
    const result = await detectLocation();
    if (!result) return;
    const nextForm = { ...form, location: result.address };
    setForm(nextForm);
    setGpsCoords({ lat: result.lat, lon: result.lon });
    await runDuplicateCheck(nextForm);
  }

  async function handlePhotoChange(photoUrl) {
    setForm((prev) => ({ ...prev, photoUrl }));
    setAiMeta(null);
    setDupResult(null);

    if (!photoUrl) return;

    setAiAnalyzing(true);
    setError('');
    setNotice('');
    try {
      const analysis = await api.post('/public/analyze-photo', { photoUrl });
      if (!analysis.isValid) {
        setForm((prev) => ({ ...prev, photoUrl: '' }));
        setError(`Foto rechazada por verificación IA: ${analysis.rejectionReason || 'La imagen no parece corresponder a una incidencia urbana.'}`);
        return;
      }
      const nextForm = {
        ...form,
        photoUrl,
        typeCode: analysis.typeCode || form.typeCode,
        title: analysis.title || form.title,
        description: analysis.description || form.description,
      };
      setForm(nextForm);
      setAiMeta({ severity: analysis.severity });
      setNotice('IA completó la categoría, el título y la descripción a partir de tu foto. Solo indica la ubicación.');
      if (nextForm.location?.trim().length >= 3) {
        runDuplicateCheck(nextForm);
      }
    } catch (e) {
      setError(`No se pudo auto-clasificar la foto (${e.message}), pero puedes llenar los campos manualmente.`);
    } finally {
      setAiAnalyzing(false);
    }
  }

  async function submitAnonymous(asDraft) {
    setError('');
    setNotice('');

    if (!asDraft && form.location?.trim().length >= 3) {
      const check = dupResult ?? (await runDuplicateCheck(form));
      if (check?.isDuplicate) {
        setError('Reporte duplicado bloqueado: ya existe una solicitud activa para este mismo problema en esa ubicación.');
        return;
      }
    }

    setBusy(true);
    try {
      const created = await api.post('/public/reports', { ...form, asDraft });
      setForm({ typeCode: '', title: '', description: '', location: '', photoUrl: '' });
      setAiMeta(null);
      setDupResult(null);
      setGpsCoords(null);
      setNotice(
        asDraft
          ? `Borrador anónimo guardado con el código temporal #${created.code}. Guárdalo para consultarlo o esperar su validación.`
          : `¡Solicitud anónima enviada! Tu código de seguimiento es #${created.code}.`
      );
      setTrackCode(created.code);
      setTab('rastrear');
      const detail = await api.get(`/public/reports/${encodeURIComponent(created.code)}`);
      setTracked(detail);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleTrack(e) {
    e.preventDefault();
    setError('');
    setTracked(null);
    try {
      const detail = await api.get(`/public/reports/${encodeURIComponent(trackCode)}`);
      setTracked(detail);
    } catch (err) {
      setError(err.message);
    }
  }

  const sevStyle = aiMeta?.severity ? SEVERITY_STYLE[aiMeta.severity] ?? SEVERITY_STYLE.Media : null;

  return (
    <div className="phone-shell">
      <header className="topbar">
        <div>
          <span className="chip">Modo invitado</span>
          <h1 style={{ margin: '4px 0 0', fontSize: 20 }}>CiudadAlerta</h1>
        </div>
        <div className="row">
          <Link to="/login" className="btn ghost sm">Iniciar sesión</Link>
          <Link to="/registro" className="btn sm">Crear cuenta</Link>
        </div>
      </header>

      <main className="phone-body stack">
        <div className="chips" role="tablist">
          <button type="button" className={`chip-btn ${tab === 'explorar' ? 'active' : ''}`} onClick={() => switchTab('explorar')}>
            Explorar reportes
          </button>
          <button type="button" className={`chip-btn ${tab === 'nuevo' ? 'active' : ''}`} onClick={() => switchTab('nuevo')}>
            + Reporte anónimo
          </button>
          <button type="button" className={`chip-btn ${tab === 'rastrear' ? 'active' : ''}`} onClick={() => switchTab('rastrear')}>
            Rastrear código
          </button>
        </div>

        <Alert kind="ok">{notice}</Alert>
        <Alert>{error}</Alert>

        {tab === 'explorar' && (
          <div className="stack">
            <div className="card stack">
              <Field label="Buscar incidencia" placeholder="Ej.: Luz, basura, CA-0001..." value={search} onChange={(e) => setSearch(e.target.value)} />
              <Field label="Filtrar por categoría">
                <select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)}>
                  <option value="">Todas las categorías</option>
                  {meta?.types.map((t) => (
                    <option key={t.code} value={t.code}>{t.name}</option>
                  ))}
                </select>
              </Field>
            </div>

            {reports.length === 0 ? (
              <div className="card muted center">No hay reportes públicos disponibles.</div>
            ) : (
              <ul className="guest-report-list" role="list">
                {reports.map((r) => (
                  <li
                    key={r.id}
                    className="guest-report-row"
                    onClick={() => {
                      setError('');
                      setTrackCode(r.code);
                      setTab('rastrear');
                      api.get(`/public/reports/${r.code}`).then(setTracked);
                    }}
                  >
                    <span className="guest-report-icon" aria-hidden="true">{typeIcon(r.typeCode)}</span>
                    <div className="guest-report-main">
                      <div className="guest-report-top">
                        <b>{r.title}</b>
                        <StatusChip report={r} />
                      </div>
                      <small className="muted">#{r.code} · {r.location} · {fmtDate(r.createdAt)}</small>
                    </div>
                    {r.photoUrl && (
                      <img src={r.photoUrl} alt={r.title} className="guest-report-thumb" />
                    )}
                    <span className="guest-report-arrow" aria-hidden="true">›</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {tab === 'nuevo' && (
          <div
            className="card stack"
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'stretch',
              gap: 15,
              maxWidth: 620,
              width: '100%',
              margin: '0 auto',
            }}
          >
            <div>
              <h2 className="h2" style={{ margin: 0 }}>Solicitud ciudadana anónima</h2>
              <p className="muted" style={{ margin: '4px 0 0' }}>
                Sube una foto del problema y la IA completará automáticamente los datos por ti.
              </p>
            </div>

            <PhotoPicker value={form.photoUrl} onChange={handlePhotoChange} />

            {aiAnalyzing && (
              <div
                style={{
                  padding: '10px 14px',
                  borderRadius: 10,
                  background: '#eff6ff',
                  border: '1px solid #bfdbfe',
                  color: '#1d4ed8',
                  fontSize: 13,
                  fontWeight: 500,
                }}
              >
                Analizando imagen con visión artificial… detectando categoría, descripción y urgencia.
              </div>
            )}

            {sevStyle && !aiAnalyzing && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '10px 14px',
                  borderRadius: 10,
                  background: sevStyle.bg,
                  border: `1px solid ${sevStyle.border}`,
                  color: sevStyle.color,
                  fontSize: 13,
                }}
              >
                <span>✨ Clasificado automáticamente por IA</span>
                <strong>Urgencia: {aiMeta.severity}</strong>
              </div>
            )}

            <Field label="Categoría">
              <select required value={form.typeCode} onChange={set('typeCode')} disabled={aiAnalyzing}>
                <option value="">Elige una categoría…</option>
                {meta?.types.map((t) => (
                  <option key={t.code} value={t.code}>{t.name}</option>
                ))}
              </select>
            </Field>

            <Field
              label="Título del problema"
              placeholder="Ej.: Fuga de agua en esquina"
              required
              value={form.title}
              onChange={set('title')}
              disabled={aiAnalyzing}
            />

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <button
                type="button"
                className="btn ghost block"
                disabled={locating}
                onClick={handleUseGps}
                style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}
              >
                <span aria-hidden="true">📍</span>
                {locating ? 'Obteniendo ubicación GPS…' : 'Usar mi ubicación actual'}
              </button>

              {gpsCoords && !geoError && (
                <div
                  style={{
                    padding: '8px 12px',
                    borderRadius: 10,
                    background: '#ecfdf5',
                    border: '1px solid #a7f3d0',
                    color: '#047857',
                    fontSize: 12,
                  }}
                >
                  ✓ Ubicación GPS detectada ({gpsCoords.lat.toFixed(5)}, {gpsCoords.lon.toFixed(5)}).
                </div>
              )}

              <Alert>{geoError}</Alert>

              <Field
                label="Ubicación o referencia"
                placeholder="Calle principal, sector..."
                required
                value={form.location}
                onChange={set('location')}
              />
            </div>

            {checkingDup && (
              <small className="muted">Verificando si ya existe un reporte similar en esta ubicación…</small>
            )}

            {dupResult?.isDuplicate && (
              <div
                style={{
                  padding: '14px',
                  borderRadius: 12,
                  background: '#fffbeb',
                  border: '1px solid #f59e0b',
                  color: '#92400e',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                }}
              >
                <strong style={{ fontSize: 14 }}>⚠️ Reporte duplicado detectado por IA</strong>
                <p style={{ margin: 0, fontSize: 13 }}>{dupResult.explanation}</p>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {dupResult.matches.map((m) => (
                    <div
                      key={m.code}
                      style={{
                        padding: '8px 10px',
                        borderRadius: 8,
                        background: '#ffffff',
                        border: '1px solid #fde68a',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 8,
                      }}
                    >
                      <div style={{ fontSize: 12 }}>
                        <b>#{m.code} · {m.title}</b>
                        <div className="muted">{m.location}</div>
                      </div>
                      <button
                        type="button"
                        className="btn ghost sm"
                        onClick={() => {
                          setError('');
                          setTrackCode(m.code);
                          setTab('rastrear');
                          api.get(`/public/reports/${m.code}`).then(setTracked);
                        }}
                      >
                        Rastrear
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <Field label="Descripción">
              <textarea
                rows={4}
                placeholder="Describe qué ocurre..."
                required
                value={form.description}
                onChange={set('description')}
                disabled={aiAnalyzing}
              />
            </Field>

            <button type="button" className="btn block" disabled={busy || aiAnalyzing || checkingDup || locating} onClick={() => submitAnonymous(false)}>
              {busy ? 'Enviando…' : checkingDup ? 'Verificando duplicados…' : 'Enviar solicitud anónima'}
            </button>
            <button type="button" className="btn ghost block" disabled={busy || aiAnalyzing || checkingDup || locating} onClick={() => submitAnonymous(true)}>
              Guardar como borrador (pendiente de validar)
            </button>
          </div>
        )}

        {tab === 'rastrear' && (
          <div className="stack">
            <form className="card stack" onSubmit={handleTrack}>
              <Field label="Código de reporte o borrador" placeholder="Ej.: CA-0001 o BORR-A1B2C3" required value={trackCode} onChange={(e) => setTrackCode(e.target.value)} />
              <button className="btn block">Consultar estado</button>
            </form>

            {tracked && (
              <div className="card tracked-card">
                <div className="tracked-left">
                  <div className="row-between">
                    <b>{typeIcon(tracked.report.typeCode)} {tracked.report.title}</b>
                    <StatusChip report={tracked.report} />
                  </div>

                  {tracked.report.photoUrl ? (
                    <img
                      src={tracked.report.photoUrl}
                      alt={tracked.report.title}
                      className="report-detail-photo"
                    />
                  ) : (
                    <div className="muted" style={{ padding: '14px', background: '#f8fafc', borderRadius: 12, border: '1px dashed #cbd5e1', textAlign: 'center' }}>
                      Sin foto adjunta en este reporte.
                    </div>
                  )}

                  <ol className="timeline">
                    {tracked.history.map((h, i) => (
                      <li key={i} className="done">
                        <b>{h.label}</b>
                        <small className="muted">{fmtDate(h.createdAt)}</small>
                        {h.reason && <small>{h.reason}</small>}
                      </li>
                    ))}
                  </ol>
                </div>

                <dl className="review tracked-right">
                  <dt>Código</dt><dd>#{tracked.report.code}</dd>
                  <dt>Categoría</dt><dd>{tracked.report.typeName}</dd>
                  <dt>Ubicación</dt><dd>{tracked.report.location}</dd>
                  <dt>Descripción</dt><dd>{tracked.report.description}</dd>
                  <dt>Autor</dt><dd>{tracked.report.createdBy.name}</dd>
                </dl>
              </div>
            )}
          </div>
        )}
      </main>
    </div>
  );
}