// HU-2.2 — Registro y seguimiento de reportes (operaciones): creación, borradores, anónimos, validación, ciclo de vida e historial.
import { can } from '../domain/permissions.js';
import {
  CLOSED_STATUSES,
  INITIAL_STATUS,
  REPORT_CODE_RE,
  STATUS_KEYS,
  TRANSITIONS,
  canTransition,
  needsReason,
  operationsMeta,
  statusLabel,
} from '../domain/operations.js';
import { badRequest, conflict, notFound } from '../http/errors.js';
import { addHours } from '../lib/dates.js';
import { intInRange, optionalText, requireText } from '../lib/validate.js';
import { assertCanResolve } from './approvals.service.js';
import { canAssign, seesAllReports } from './operations-context.js';

const TITLE = { field: 'title', label: 'El título', min: 3, max: 120 };
const DESCRIPTION = { field: 'description', label: 'La descripción', min: 10, max: 2000 };
const LOCATION = { field: 'location', label: 'La ubicación', min: 3, max: 200 };
const REASON = { field: 'reason', label: 'El motivo', min: 3, max: 500 };
const CONTACT_NOTE = { field: 'contactNote', label: 'El contacto opcional', min: 3, max: 160 };

export function createReportsService({ repos, ctx, changeLog, notifications, clock = () => new Date() }) {
  /** Siguientes estados que este usuario puede elegir ahora, con el motivo si una regla lo impide (para los botones). */
  async function allowedTransitions(actor, report) {
    if (!actor) return [];
    if (report.status === 'borrador' && report.createdBy === actor.user.id && !seesAllReports(actor)) {
      return [
        { to: 'reportado', label: 'Enviar reporte oficial', reasonRequired: false, blocked: null },
        { to: 'rechazado', label: 'Descartar borrador', reasonRequired: true, blocked: null },
      ];
    }
    if (!seesAllReports(actor) || !can(actor.permissions, 'operaciones', 'update')) return [];
    if (!canAssign(actor) && report.assigneeId !== actor.user.id && report.status !== 'borrador') return [];
    const out = [];
    for (const to of TRANSITIONS[report.status] ?? []) {
      let blocked = null;
      if (to === 'en_proceso' && !report.assigneeId) blocked = 'Asigna un responsable primero.';
      if (to === 'resuelto') blocked = await assertCanResolve(repos, report).then(() => null, (e) => e.message);
      const label = report.status === 'borrador' && to === 'validado'
        ? 'Validar y crear reporte oficial'
        : statusLabel(to);
      out.push({ to, label, reasonRequired: needsReason(report.status, to), blocked });
    }
    return out;
  }

  /** Detalle + historial (pantalla 13 «Seguimiento»). */
  async function getDetail(actor, idOrCode) {
    const report = await ctx.loadReport(actor, idOrCode);
    const staff = seesAllReports(actor);
    const [value] = await ctx.serializeReports([report], { staff });
    const history = await repos.reportHistory.listByReport(report.id);
    const names = staff ? await ctx.userNames(history.map((h) => h.changedBy)) : new Map();
    return {
      report: value,
      history: history.map((h) => ({
        fromStatus: h.fromStatus,
        toStatus: h.toStatus,
        label: statusLabel(h.toStatus),
        reason: h.reason,
        changedBy: staff ? (names.get(h.changedBy) ?? null) : null,
        createdAt: h.createdAt,
      })),
      allowedTransitions: await allowedTransitions(actor, report),
    };
  }

  function validatePhotoUrl(raw) {
    if (raw === undefined || raw === null || String(raw).trim() === '') return null;
    const val = String(raw).trim();
    const isDataImage = /^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(val);
    const isHttpUrl = /^https?:\/\/.+/i.test(val) && val.length <= 2048;
    if (!isDataImage && !isHttpUrl) {
      throw badRequest('invalid_photo', 'La imagen debe ser PNG, JPG o WEBP válida.');
    }
    if (val.length > 2_200_000) {
      throw badRequest('photo_too_large', 'La imagen es demasiado pesada (máximo 1.5 MB).');
    }
    return val;
  }

  async function validateReportPayload(body) {
    const type = body.typeCode ? await repos.reportTypes.findByCode(String(body.typeCode)) : null;
    if (!type || !type.isActive) throw badRequest('invalid_type', 'Elige un tipo de reporte válido.');
    const title = requireText(body.title, TITLE);
    const description = requireText(body.description, DESCRIPTION);
    const location = requireText(body.location, LOCATION);
    const contactNote = optionalText(body.contactNote, CONTACT_NOTE);
    const photoUrl = validatePhotoUrl(body.photoUrl);
    const asDraft = Boolean(body.asDraft);
    return { type, title, description, location, contactNote, photoUrl, asDraft };
  }

  return {
    async meta() {
      return { ...operationsMeta(), types: (await repos.reportTypes.list()).filter((t) => t.isActive) };
    },

    /** Creación con usuario autenticado (puede guardarse como 'borrador' o enviarse como 'reportado', incluso marcándolo como anónimo). */
    async create(actor, body = {}) {
      return changeLog.track(actor, { entity: 'report', action: 'create' }, async () => {
        const { type, title, description, location, contactNote, photoUrl, asDraft } = await validateReportPayload(body);
        const isAnonymous = Boolean(body.isAnonymous);
        const initialStatus = asDraft ? 'borrador' : INITIAL_STATUS;
        const now = clock();
        const report = await repos.reports.create({
          typeCode: type.code,
          title,
          description,
          location,
          status: initialStatus,
          createdBy: actor.user.id,
          isAnonymous,
          contactNote,
          photoUrl,
          dueAt: addHours(now, type.slaHours),
          createdAt: now,
        });
        await repos.reportHistory.add({
          reportId: report.id,
          fromStatus: null,
          toStatus: initialStatus,
          reason: asDraft ? 'Guardado como borrador pendiente de validación.' : null,
          changedBy: actor.user.id,
          createdAt: now,
        });
        const [value] = await ctx.serializeReports([report], { staff: seesAllReports(actor) });
        return {
          value,
          entityId: report.code,
          reportId: report.id,
          newValues: { code: report.code, typeCode: type.code, title, location, status: initialStatus, isAnonymous, dueAt: report.dueAt },
        };
      });
    },

    /** Creación pública sin sesión iniciada (solicitud anónima o borrador anónimo). */
    async createAnonymous(body = {}) {
      const { type, title, description, location, contactNote, photoUrl, asDraft } = await validateReportPayload(body);
      const initialStatus = asDraft ? 'borrador' : INITIAL_STATUS;
      const now = clock();
      const report = await repos.reports.create({
        typeCode: type.code,
        title,
        description,
        location,
        status: initialStatus,
        createdBy: null,
        isAnonymous: true,
        contactNote,
        photoUrl,
        dueAt: addHours(now, type.slaHours),
        createdAt: now,
      });
      await repos.reportHistory.add({
        reportId: report.id,
        fromStatus: null,
        toStatus: initialStatus,
        reason: asDraft ? 'Borrador anónimo guardado.' : 'Solicitud ciudadana anónima.',
        changedBy: null,
        createdAt: now,
      });
      const [value] = await ctx.serializeReports([report], { staff: false });
      return value;
    },

    /** Exploración pública para modo invitado (solo reportes oficiales, nunca borradores ni datos internos). */
    async listPublic(query = {}) {
      const page = intInRange(query.page, { def: 1, min: 1, max: 100000 });
      const limit = intInRange(query.limit, { def: 20, min: 1, max: 100 });
      const f = { excludeDrafts: true };
      if (query.typeCode) {
        if (!(await repos.reportTypes.findByCode(String(query.typeCode)))) {
          throw badRequest('invalid_type', 'El tipo de reporte no existe.');
        }
        f.typeCode = String(query.typeCode);
      }
      if (query.status && query.status !== 'borrador' && STATUS_KEYS.includes(String(query.status))) {
        f.statuses = [String(query.status)];
      }
      if (query.q) f.q = String(query.q).trim().replace(/^#/, '').slice(0, 100);
      const { items, total } = await repos.reports.list({ ...f, limit, offset: (page - 1) * limit });
      return { items: await ctx.serializeReports(items, { staff: false }), total, page, limit };
    },

    /** Consulta pública puntual por código oficial (CA-XXXX) o borrador temporal (BORR-XXXX) para invitados/anónimos. */
    async getPublic(code) {
      const clean = String(code ?? '').trim().replace(/^#/, '');
      if (!REPORT_CODE_RE.test(clean) && !/^BORR-[A-Z0-9]{4,}$/i.test(clean)) {
        throw notFound('report_not_found', 'Reporte no encontrado.');
      }
      const report = await repos.reports.findByCode(clean);
      if (!report) throw notFound('report_not_found', 'Reporte no encontrado.');
      const [value] = await ctx.serializeReports([report], { staff: false });
      const history = await repos.reportHistory.listByReport(report.id);
      return {
        report: value,
        history: history.map((h) => ({
          fromStatus: h.fromStatus,
          toStatus: h.toStatus,
          label: statusLabel(h.toStatus),
          reason: h.reason,
          changedBy: null,
          createdAt: h.createdAt,
        })),
      };
    },

    async list(actor, query = {}) {
      const page = intInRange(query.page, { def: 1, min: 1, max: 100000 });
      const limit = intInRange(query.limit, { def: 20, min: 1, max: 100 });
      const filters = await ctx.parseReportFilters(actor, query);
      const { items, total } = await repos.reports.list({ ...filters, limit, offset: (page - 1) * limit });
      return { items: await ctx.serializeReports(items, { staff: seesAllReports(actor) }), total, page, limit };
    },

    get: getDetail,

    /** Cambia el estado si la transición está permitida y se cumplen sus reglas. Si sale de 'borrador' a oficial, genera su folio CA-XXXX. */
    async transition(actor, idOrCode, body = {}) {
      const report = await ctx.loadReport(actor, idOrCode);
      return changeLog.track(actor, { entity: 'report', action: 'status_change', entityId: report.code, reportId: report.id }, async () => {
        const to = String(body.to ?? '');
        if (!STATUS_KEYS.includes(to)) throw badRequest('invalid_status', 'El estado indicado no existe.');

        const isOwnerPromotingDraft = report.status === 'borrador' && report.createdBy === actor.user.id && !seesAllReports(actor);
        if (!isOwnerPromotingDraft && report.status !== 'borrador') {
          ctx.assertCanWork(actor, report);
        }

        const from = report.status;
        if (!canTransition(from, to)) {
          const allowed = (TRANSITIONS[from] ?? []).map(statusLabel);
          throw conflict(
            'invalid_transition',
            `No se puede pasar de «${statusLabel(from)}» a «${statusLabel(to)}».` +
              (allowed.length ? ` Desde «${statusLabel(from)}» solo se permite: ${allowed.join(', ')}.` : ' El reporte ya está cerrado.'),
            { from, to, allowed: TRANSITIONS[from] ?? [] },
          );
        }
        if (to === 'en_proceso' && !report.assigneeId) {
          throw conflict('assignee_required', 'Asigna un responsable antes de pasar el reporte a «En proceso».');
        }
        const reason = needsReason(from, to) ? requireText(body.reason, REASON) : optionalText(body.reason, REASON);
        if (to === 'resuelto') await assertCanResolve(repos, report);

        const now = clock();
        const patch = { status: to, updatedAt: now };

        // Si estaba en borrador y se valida o envía oficialmente, generamos su código oficial CA-XXXX automáticamente
        let promotedCode = report.code;
        if (from === 'borrador' && (to === 'validado' || to === 'reportado') && repos.reports.nextOfficialCode) {
          promotedCode = await repos.reports.nextOfficialCode();
          patch.code = promotedCode;
        }

        if (CLOSED_STATUSES.includes(to)) patch.closedAt = now;
        if (to === 'resuelto') patch.resolvedAt = now;
        const updated = await repos.reports.update(report.id, patch, { expectedStatus: from });
        if (!updated) throw conflict('status_changed', 'El reporte cambió mientras lo editabas. Recarga e inténtalo de nuevo.');

        const historyReason = from === 'borrador' && (to === 'validado' || to === 'reportado')
          ? (reason ? `${reason} (Folio oficial generado: ${promotedCode})` : `Borrador validado y creado oficialmente como ${promotedCode}.`)
          : reason;

        await repos.reportHistory.add({
          reportId: report.id,
          fromStatus: from,
          toStatus: to,
          reason: historyReason,
          changedBy: actor.user.id,
          createdAt: now,
        });

        // Si el trabajo sale de «En proceso», las aprobaciones que quedaban pendientes ya no aplican.
        if (from === 'en_proceso') {
          const rounds = (await repos.approvals.listByReport(report.id)).map((a) => a.round);
          if (rounds.length) await repos.approvals.cancelPending(report.id, Math.max(...rounds));
        }

        if (report.createdBy && report.createdBy !== actor.user.id) {
          await notifications.notify({
            userId: report.createdBy,
            kind: 'status_changed',
            title: from === 'borrador' && to === 'validado'
              ? `Tu borrador fue validado y creado como ${promotedCode}`
              : `Tu reporte ${promotedCode} está ${statusLabel(to).toLowerCase()}`,
            body: reason ? `${report.title}. Motivo: ${reason}` : report.title,
            reportId: report.id,
          });
        }

        const codeChanged = promotedCode !== report.code;
        return {
          value: await getDetail(actor, report.id),
          oldValues: { status: from, ...(codeChanged ? { code: report.code } : {}) },
          newValues: { status: to, ...(codeChanged ? { code: promotedCode } : {}), ...(reason ? { reason } : {}) },
        };
      });
    },
  };
}