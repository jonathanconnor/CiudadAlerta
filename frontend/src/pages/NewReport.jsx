import React, { useState } from 'react';
import { api } from '../api.js';
import PhotoPicker from '../components/PhotoPicker.jsx';
import { Alert, Field } from '../components/ui.jsx';
import { useGeolocation } from '../hooks/useGeolocation.js';
import { typeIcon, useOpsMeta } from '../ops.jsx';
import { navigate } from '../router.jsx';
import CitizenShell from './CitizenShell.jsx';

// Pantallas 08, 10 y 11 del prototipo (HU-2.2) + Borradores, Reporte Anónimo, Foto con IA y GPS
const STEPS = ['Describe el problema', 'Señala el lugar', 'Revisa la información'];

const SEVERITY_STYLE = {
  Baja: { bg: '#ecfdf5', color: '#047857', border: '#a7f3d0' },
  Media: { bg: '#fffbeb', color: '#b45309', border: '#fde68a' },
  Alta: { bg: '#fff7ed', color: '#c2410c', border: '#fed7aa' },
  Crítica: { bg: '#fef2f2', color: '#b91c1c', border: '#fecaca' },
};

export default function NewReport() {
  const meta = useOpsMeta();
  const [step, setStep] = useState(0);
  const [form, setForm] = useState({ typeCode: '', title: '', description: '', location: '', photoUrl: '', isAnonymous: false });
  const [consent, setConsent] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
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

  const set = (k) => (e) => {
    setForm({ ...form, [k]: e.target.value });
    if (k === 'location' || k === 'typeCode') {
      setDupResult(null);
      setError('');
      setGeoError('');
    }
  };
  const type = meta?.types.find((t) => t.code === form.typeCode);

  async function handleUseGps() {
    setError('');
    setDupResult(null);
    const result = await detectLocation();
    if (!result) return;
    setForm((prev) => ({ ...prev, location: result.address }));
    setGpsCoords({ lat: result.lat, lon: result.lon });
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
      setForm((prev) => ({
        ...prev,
        photoUrl,
        typeCode: analysis.typeCode || prev.typeCode,
        title: analysis.title || prev.title,
        description: analysis.description || prev.description,
      }));
      setAiMeta({ severity: analysis.severity });
      setNotice('IA completó la categoría, el título y la descripción a partir de tu foto.');
    } catch (e) {
      setError(`No se pudo auto-clasificar la foto (${e.message}), pero puedes completar los campos manualmente.`);
    } finally {
      setAiAnalyzing(false);
    }
  }

  async function next(e) {
    e.preventDefault();
    setError('');

    if (step === 0) {
      if (!form.typeCode) return setError('Elige la categoría del problema.');
      setDupResult(null);
      setStep(1);
      return;
    }

    if (step === 1) {
      if (dupResult?.isDuplicate) {
        setError('Reporte duplicado bloqueado: ya existe una solicitud activa para este mismo problema en esa ubicación.');
        return;
      }

      setCheckingDup(true);
      try {
        const check = await api.post('/public/check-duplicates', {
          typeCode: form.typeCode,
          title: form.title,
          location: form.location,
          description: form.description,
        });
        setDupResult(check);
        if (check?.isDuplicate) {
          setError('Reporte duplicado bloqueado: ya existe una solicitud activa para este mismo problema en esa ubicación.');
          return;
        }
      } catch {
        // Si falla la red en el chequeo, el servidor también valida al publicar
      } finally {
        setCheckingDup(false);
      }

      setStep(2);
    }
  }

  async function publish(asDraft = false) {
    setBusy(true);
    setError('');
    try {
      const r = await api.post('/reports', { ...form, asDraft });
      navigate(`/seguimiento?id=${r.code}&nuevo=1`);
    } catch (x) {
      setError(x.message);
      setBusy(false);
    }
  }

  const sevStyle = aiMeta?.severity ? SEVERITY_STYLE[aiMeta.severity] ?? SEVERITY_STYLE.Media : null;

  return (
    <CitizenShell path="/reportes/nuevo" title="Nuevo reporte" subtitle={`Paso ${step + 1} de ${STEPS.length} · ${STEPS[step]}`} back={step === 0 ? '/inicio' : undefined}>
      {step > 0 && <button className="btn ghost sm" style={{ marginBottom: 12 }} onClick={() => { setError(''); setStep(step - 1); }}>‹ Anterior</button>}

      {step === 0 && (
        <form className="stack" onSubmit={next}>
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

          <Alert kind="ok">{notice}</Alert>

          <div className="field"><span>Categoría del problema</span></div>
          <div className="type-grid" role="radiogroup" aria-label="Categoría">
            {meta?.types.map((t) => (
              <button
                type="button"
                key={t.code}
                role="radio"
                aria-checked={form.typeCode === t.code}
                disabled={aiAnalyzing}
                className={`type-tile ${form.typeCode === t.code ? 'selected' : ''}`}
                onClick={() => {
                  setForm({ ...form, typeCode: t.code });
                  setDupResult(null);
                }}
              >
                <i aria-hidden="true">{typeIcon(t.code)}</i>{t.name}
              </button>
            ))}
          </div>

          <Field
            label="Título"
            placeholder="Ej.: Poste de luz apagado"
            required
            minLength={3}
            maxLength={120}
            value={form.title}
            onChange={set('title')}
            disabled={aiAnalyzing}
          />
          <Field label="Descripción">
            <textarea
              rows={4}
              placeholder="Explica qué sucede y desde cuándo..."
              required
              minLength={10}
              maxLength={2000}
              value={form.description}
              onChange={set('description')}
              disabled={aiAnalyzing}
            />
          </Field>

          <label className="check">
            <input type="checkbox" checked={form.isAnonymous} onChange={(e) => setForm({ ...form, isAnonymous: e.target.checked })} />
            Enviar como reporte anónimo (ocultar mi nombre público).
          </label>
          <Alert>{error}</Alert>
          <button className="btn block" disabled={aiAnalyzing}>Continuar</button>
        </form>
      )}

      {step === 1 && (
        <form className="stack" onSubmit={next}>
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
              ✓ Ubicación GPS detectada ({gpsCoords.lat.toFixed(5)}, {gpsCoords.lon.toFixed(5)}). Puedes editar la referencia si deseas.
            </div>
          )}

          <Alert>{geoError}</Alert>

          <Field label="Referencia o dirección" placeholder="Calle 10, Villa Mella" required minLength={3} maxLength={200} value={form.location} onChange={set('location')} />
          <p className="muted" style={{ margin: 0 }}>Usaremos una ubicación aproximada por privacidad.</p>

          <Alert>{error}</Alert>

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
                      onClick={() => navigate(`/seguimiento?id=${m.code}`)}
                    >
                      Ver caso
                    </button>
                  </div>
                ))}
              </div>
              <small>Cambia la dirección o referencia si se trata de otra calle o sector.</small>
            </div>
          )}

          <button className="btn block" disabled={checkingDup || locating || dupResult?.isDuplicate}>
            {checkingDup ? 'Verificando reportes cercanos con IA…' : 'Continuar'}
          </button>
        </form>
      )}

      {step === 2 && (
        <div className="stack">
          <dl className="card review">
            <dt>Categoría</dt><dd>{type?.name}</dd>
            <dt>Título</dt><dd>{form.title}</dd>
            <dt>Ubicación</dt><dd>{form.location}</dd>
            <dt>Descripción</dt><dd>{form.description}</dd>
            <dt>Modalidad</dt><dd>{form.isAnonymous ? 'Anónimo' : 'Con mi usuario'}</dd>
            {aiMeta?.severity && <><dt>Urgencia IA</dt><dd><b>{aiMeta.severity}</b></dd></>}
            {form.photoUrl && (
              <>
                <dt>Evidencia</dt>
                <dd><img src={form.photoUrl} alt="Vista previa" className="report-detail-photo" /></dd>
              </>
            )}
            {type && <><dt>Plazo de atención</dt><dd>{type.slaHours} horas</dd></>}
          </dl>
          <label className="check">
            <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
            Confirmo que la información es correcta.
          </label>
          <Alert>{error}</Alert>
          <button className="btn block" disabled={!consent || busy} onClick={() => publish(false)}>
            {busy ? 'Publicando…' : 'Publicar reporte oficial'}
          </button>
          <button className="btn ghost block" disabled={busy} onClick={() => publish(true)}>
            Guardar como borrador (pendiente de validar)
          </button>
          <button className="btn ghost block" onClick={() => setStep(0)}>Editar información</button>
        </div>
      )}
    </CitizenShell>
  );
}