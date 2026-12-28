// El modelo 3D de cada plato: el que llega de un escaneo espera en borrador, el restaurante decide y siempre se puede volver
// al anterior.
import { q, one, tx } from '../base/db.mjs';
import { sizeText } from '../base/comun.mjs';
import { AppError } from '../base/errores.mjs';
import { saveModel, getFile, deleteOrphanMedia } from '../carta/archivos.mjs';
import { recordVersion } from './consumo.mjs';
import { dropFrames } from './fotogramas.mjs';

/**
 * Prepara el GLB de un escaneo y lo entrega al plato.
 * - medido: el motor ya lo escaló con el tapete; no se vuelve a escalar con la medida escrita en la ficha.
 * - draft: queda en borrador hasta que el restaurante lo aprueba; la carta sigue con el modelo actual.
 */
export async function attachScanModel(scan, glb, { up = 'y', flip = false, status = null, run = null, medido = false, draft = false, notes = {} } = {}) {
  const model = await saveModel(glb, { diameterCm: scan.width_cm, up, flip, keepScale: medido });
  if (scan.bottle && Math.abs(model.heightCm - scan.height_cm) > Math.max(.15, scan.height_cm*.025)) {
    await deleteOrphanMedia([model.id]);
    throw new AppError('El modelo no coincide con la altura medida. Revisa la captura y el motor de la laptop.');
  }
  const dish = await one('SELECT id FROM dishes WHERE id = $1', [scan.dish_id]);
  if (!dish) { await deleteOrphanMedia([model.id]); return null; }
  const info = {
    status: status || (scan.engine === 'ia' ? 'ia' : 'escaneado'), scan: Number(scan.id), run,
    widthCm: medido ? model.widthCm : scan.width_cm, depthCm: medido ? model.depthCm : scan.depth_cm,
    heightCm: medido ? model.heightCm : scan.height_cm ?? model.heightCm, medido, ...notes,
  };
  const old = await one('SELECT draft_model_id FROM dishes WHERE id=$1', [scan.dish_id]);
  await q('UPDATE dishes SET draft_model_id=$2, draft_info=$3, updated_at=now() WHERE id=$1', [scan.dish_id, model.id, JSON.stringify(info)]);
  await deleteOrphanMedia([old?.draft_model_id]);
  await q(`UPDATE scans SET status = 'listo', error = NULL, updated_at = now() WHERE id = $1`, [scan.id]);
  await dropFrames(scan.id);
  if (!draft) await approveModel(scan.dish_id);
  return model;
}

/* ---------- El restaurante decide qué modelo se ve en la carta ---------- */

const infoOf = (d) => ({ status: d.model_status, widthCm: d.width_cm, depthCm: d.depth_cm, heightCm: d.height_cm, sizeLabel: d.size_label });

export async function approveModel(id) {
  return tx(async () => {
    const d = await one('SELECT * FROM dishes WHERE id=$1 FOR UPDATE', [id]);
    if (!d) throw new AppError('Ese plato no existe', 404);
    if (!d.draft_model_id) throw new AppError('No hay ningún modelo pendiente de aprobar', 409);
    const n = d.draft_info || {};
    await q(`UPDATE dishes SET model_id=draft_model_id, model_status=$2, width_cm=COALESCE($3,width_cm), depth_cm=COALESCE($4,depth_cm),
        height_cm=COALESCE($5,height_cm), size_label=CASE WHEN $6 THEN $7 ELSE size_label END,
        previous_model_id=model_id, previous_info=CASE WHEN model_id IS NULL THEN NULL ELSE $8::jsonb END,
        draft_model_id=NULL, draft_info=NULL, updated_at=now() WHERE id=$1`,
      [id, n.status || 'escaneado', n.widthCm ?? null, n.depthCm ?? null, n.heightCm ?? null, n.medido === true, sizeText(n.widthCm, n.heightCm), JSON.stringify(infoOf(d))]);
    await recordVersion(id, { id: d.draft_model_id }, n.scan ? { id: n.scan } : null, n.run);
    await deleteOrphanMedia([d.previous_model_id]);
    return { id, approved: true };
  });
}

export async function rejectModel(id) {
  const d = await one('SELECT draft_model_id FROM dishes WHERE id=$1', [id]);
  if (!d) throw new AppError('Ese plato no existe', 404);
  if (!d.draft_model_id) throw new AppError('No hay ningún modelo pendiente de aprobar', 409);
  await q('UPDATE dishes SET draft_model_id=NULL, draft_info=NULL, updated_at=now() WHERE id=$1', [id]);
  await deleteOrphanMedia([d.draft_model_id]);
  return { id, approved: false };
}

/** Intercambia el modelo actual y el anterior: se puede deshacer. */
export async function restorePrevious(id) {
  return tx(async () => {
    const d = await one('SELECT * FROM dishes WHERE id=$1 FOR UPDATE', [id]);
    if (!d) throw new AppError('Ese plato no existe', 404);
    if (!d.previous_model_id) throw new AppError('Este plato no tiene un modelo anterior guardado', 409);
    const n = d.previous_info || {};
    await q(`UPDATE dishes SET model_id=previous_model_id, model_status=COALESCE($2,model_status), width_cm=COALESCE($3,width_cm), depth_cm=COALESCE($4,depth_cm),
        height_cm=COALESCE($5,height_cm), size_label=COALESCE($6,size_label), previous_model_id=model_id, previous_info=$7::jsonb, updated_at=now() WHERE id=$1`,
      [id, n.status ?? null, n.widthCm ?? null, n.depthCm ?? null, n.heightCm ?? null, n.sizeLabel ?? null, JSON.stringify(infoOf(d))]);
    return { id };
  });
}

/** Gira el modelo actual del plato (tumbado o boca abajo) sin volver a subirlo. Mantiene la medida real. */
export async function reorientDish(id, body) {
  const dish = await one('SELECT model_id, width_cm, height_cm FROM dishes WHERE id = $1', [id]);
  if (!dish) throw new AppError('Ese plato no existe', 404);
  if (!dish.model_id) throw new AppError('Este plato no tiene modelo 3D');
  const up = body?.up === 'z' ? 'z' : 'y';
  const flip = body?.flip === true;
  if (up === 'y' && !flip) throw new AppError('Elige si el modelo está tumbado o boca abajo');
  const file = await getFile(dish.model_id);
  if (!file) throw new AppError('No se encuentra el modelo del plato', 404);
  const model = await saveModel(file.bytes, { diameterCm: dish.width_cm || undefined, heightCm: dish.width_cm ? undefined : dish.height_cm || 10, up, flip });
  await q('UPDATE dishes SET model_id = $2, updated_at = now() WHERE id = $1', [id, model.id]);
  await recordVersion(id, model);
  await deleteOrphanMedia([dish.model_id]);
  return { id, model: { widthCm: model.widthCm, heightCm: model.heightCm } };
}
