// Consumo y calidad de los modelos. La administración ve todos los locales; cada local, el suyo.
import { inRestaurant, one, tx } from '../lib/base/db.mjs';
import { UUID } from '../lib/base/comun.mjs';
import { AppError } from '../lib/base/errores.mjs';
import { getFile } from '../lib/carta/archivos.mjs';
import { resolveSite } from '../lib/servicio/locales.mjs';
import { overview, report, reviewModel, saveLimits } from '../lib/modelos3d/consumo.mjs';
import { startPhotoScan } from '../lib/modelos3d/captura.mjs';

export function usageRoutes(admin, { wrap, json, isPlatform }) {
  const platformOnly = (req, res, next) => (isPlatform(req.user) ? next() : res.status(403).json({ error: 'Solo administración.' }));
  const ownerOnly = (req, res, next) => (req.user.is_owner || isPlatform(req.user) ? next() : res.status(403).json({ error: 'Solo propietarios.' }));
  /** Sin :slug, el local de la sesión. Con :slug, el que elija la administración. */
  const target = async (req, fn) => {
    if (!req.params.slug) return fn();
    if (!isPlatform(req.user)) throw new AppError('Acceso reservado.', 403);
    const site = await resolveSite(req.params.slug);
    if (!site) throw new AppError('Restaurante desconocido.', 404);
    if (!site.active && req.method !== 'GET') throw new AppError('Restaurante suspendido.', 409);
    return inRestaurant(site, fn);
  };
  admin.get('/usage/all', platformOnly, wrap(async (req, res) => res.json(await overview(req))));
  for (const base of ['/usage', '/restaurants/:slug/usage']) {
    admin.get(base, wrap(async (req, res) => {
      const internal = isPlatform(req.user); // se pregunta antes de entrar en el local: dentro nadie es la administración
      res.json(await target(req, () => tx(() => report(internal, true))));
    }));
    admin.put(`${base}/limits`, platformOnly, json, wrap(async (req, res) => res.json(await target(req, () => saveLimits(req.body)))));
    admin.get(`${base}/model/:id`, wrap(async (req, res) => {
      const { id } = req.params;
      const file = UUID.test(id) && await target(req, async () => (await one('SELECT id FROM dishes WHERE model_id=$1', [id]) ? getFile(id) : null));
      if (!file) return res.sendStatus(404);
      res.type('model/gltf-binary').send(file.bytes);
    }));
    admin.post(`${base}/review/:id`, ownerOnly, wrap(async (req, res) => res.json(await target(req, () => reviewModel(req.params.id)))));
    admin.post(`${base}/regenerate/:id`, ownerOnly, wrap(async (req, res) => res.status(202).json(await target(req, async () => {
      const last = await one('SELECT bottle FROM scans WHERE dish_id=$1 ORDER BY id DESC LIMIT 1', [req.params.id]);
      if (last?.bottle) throw new AppError('Graba una nueva vuelta de la botella.', 409);
      return startPhotoScan(req.params.id, {});
    }))));
  }
}
