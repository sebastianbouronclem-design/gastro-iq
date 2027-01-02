-- Gastro IQ · esquema de cada restaurante. La raíz usa public y cada local su propio esquema.
-- Precios en céntimos, fechas en UTC (timestamptz), archivos en la tabla media (bytea).

CREATE TABLE IF NOT EXISTS settings (
  key   text PRIMARY KEY,
  value text NOT NULL
);

CREATE TABLE IF NOT EXISTS categories (
  id   text PRIMARY KEY,
  name text NOT NULL,
  sort integer NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS media (
  id         uuid PRIMARY KEY,
  kind       text NOT NULL CHECK (kind IN ('photo', 'model')),
  mime       text NOT NULL,
  bytes      bytea NOT NULL,
  size_bytes integer NOT NULL CHECK (size_bytes > 0),
  sha256     text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS dishes (
  id           text PRIMARY KEY,
  category_id  text NOT NULL REFERENCES categories(id) ON UPDATE CASCADE,
  name         text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  description  text NOT NULL DEFAULT '',
  price_cents  integer NOT NULL CHECK (price_cents >= 0),
  ingredients  text[] NOT NULL DEFAULT '{}',
  allergens    text[] NOT NULL DEFAULT '{}',
  portion      text NOT NULL DEFAULT '',
  size_label   text NOT NULL DEFAULT '',
  width_cm     real,
  depth_cm     real,
  height_cm    real,
  photo_id     uuid REFERENCES media(id) ON DELETE SET NULL,
  model_id     uuid REFERENCES media(id) ON DELETE SET NULL,
  model_status text NOT NULL DEFAULT 'provisional'
               CHECK (model_status IN ('provisional', 'escaneado', 'ia', 'externo')),
  published    boolean NOT NULL DEFAULT true,
  featured     boolean NOT NULL DEFAULT false,
  sort         integer NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS dishes_category_idx ON dishes (category_id, sort);

-- Eventos anónimos de la carta: sin IP, sin cookies, sin identificadores de persona.
CREATE TABLE IF NOT EXISTS events (
  id          bigserial PRIMARY KEY,
  type        text NOT NULL CHECK (type IN ('menu_open', 'dish_view', 'ar_click', 'ar_session', 'model_error')),
  dish_id     text,
  table_label text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS events_created_idx ON events (created_at);

-- Respuestas del cuestionario para restaurantes (validación comercial, Fase 1).
CREATE TABLE IF NOT EXISTS feedback (
  id         bigserial PRIMARY KEY,
  answers    jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Escaneos 3D enviados a KIRI Engine (API de pago por uso: 1 crédito por escaneo).
CREATE TABLE IF NOT EXISTS scans (
  id         bigserial PRIMARY KEY,
  dish_id    text NOT NULL REFERENCES dishes(id) ON DELETE CASCADE ON UPDATE CASCADE,
  serialize  text UNIQUE,
  status     text NOT NULL CHECK (status IN ('enviando', 'en_cola', 'procesando', 'listo', 'fallido')),
  frames     integer NOT NULL,
  width_cm   real,
  depth_cm   real,
  height_cm  real,
  error      text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS scans_status_idx ON scans (status);

-- Motor del escaneo: 'kiri' (nube, de pago) o 'local' (ordenador del propietario con Meshroom, gratis).
ALTER TABLE scans ADD COLUMN IF NOT EXISTS engine text NOT NULL DEFAULT 'kiri';
ALTER TABLE scans ADD COLUMN IF NOT EXISTS locked_at timestamptz;
-- Escaneo que completa a otro: el motor une sus fotos nuevas a las que conserva del anterior.
ALTER TABLE scans ADD COLUMN IF NOT EXISTS base_id bigint;

-- Fotos de un escaneo local, guardadas solo hasta que el ordenador lo procesa (luego se borran).
CREATE TABLE IF NOT EXISTS scan_frames (
  scan_id bigint NOT NULL REFERENCES scans(id) ON DELETE CASCADE,
  idx     integer NOT NULL,
  bytes   bytea NOT NULL,
  PRIMARY KEY (scan_id, idx)
);

-- Traducciones del restaurante por idioma: {"en": {"name": "...", "description": "...", "auto": true}, ...}
ALTER TABLE dishes ADD COLUMN IF NOT EXISTS i18n jsonb NOT NULL DEFAULT '{}';
ALTER TABLE categories ADD COLUMN IF NOT EXISTS i18n jsonb NOT NULL DEFAULT '{}';

-- Usuarios del panel (un solo restaurante). Cada persona entra con su correo y su contraseña.
-- session_version: al cambiar la contraseña o quitar el acceso, las sesiones abiertas dejan de valer.
CREATE TABLE IF NOT EXISTS users (
  id              bigserial PRIMARY KEY,
  email           text NOT NULL UNIQUE,
  name            text NOT NULL DEFAULT '',
  hash            text,
  is_owner        boolean NOT NULL DEFAULT false,
  invite_hash     text,
  invite_expires  timestamptz,
  session_version integer NOT NULL DEFAULT 1,
  created_at      timestamptz NOT NULL DEFAULT now(),
  last_login_at   timestamptz
);

-- 3D desde fotos/vídeo: si la mejor foto elegida por la IA debe pasar a ser la foto del plato.
ALTER TABLE scans ADD COLUMN IF NOT EXISTS set_photo boolean NOT NULL DEFAULT false;

-- Solo derivados móviles. La baja del original elimina también su copia.
CREATE TABLE IF NOT EXISTS mobile_models (
  model_id uuid PRIMARY KEY REFERENCES media(id) ON DELETE CASCADE,
  bytes bytea NOT NULL,
  sha256 text NOT NULL
);

ALTER TABLE scans ADD COLUMN IF NOT EXISTS bottle boolean NOT NULL DEFAULT false;

ALTER TABLE events ADD COLUMN IF NOT EXISTS via_qr boolean NOT NULL DEFAULT false;

-- Metadatos persistentes, sin almacenar una segunda copia de los modelos.
ALTER TABLE media ADD COLUMN IF NOT EXISTS input_bytes bigint;
ALTER TABLE media ADD COLUMN IF NOT EXISTS triangles integer;
CREATE TABLE IF NOT EXISTS model_versions (
  model_id uuid PRIMARY KEY, dish_id text NOT NULL, dish_created timestamptz NOT NULL,
  created_at timestamptz NOT NULL, size_bytes integer NOT NULL, input_bytes bigint,
  triangles integer, engine text, scan_id bigint, reviewed_at timestamptz
);
CREATE INDEX IF NOT EXISTS versions_by_dish ON model_versions(dish_id,dish_created,created_at);
INSERT INTO model_versions(model_id,dish_id,dish_created,created_at,size_bytes,input_bytes,triangles,engine)
 SELECT m.id,d.id,d.created_at,m.created_at,m.size_bytes,m.input_bytes,m.triangles,d.model_status
 FROM dishes d JOIN media m ON d.model_id=m.id ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS production_runs (
  run_id uuid PRIMARY KEY, scan_id bigint NOT NULL, dish_id text NOT NULL, model_id uuid,
  recorded_at timestamptz NOT NULL DEFAULT now(), seconds real, score smallint,
  cpu real, gpu real, ram real, frames integer, selected integer, texture text, engine text,
  failed boolean NOT NULL DEFAULT false, warning boolean NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS runs_by_date ON production_runs(recorded_at);
CREATE INDEX IF NOT EXISTS runs_by_scan ON production_runs(scan_id);
CREATE UNIQUE INDEX IF NOT EXISTS runs_by_model ON production_runs(model_id) WHERE model_id IS NOT NULL;

-- 0.18 · Alérgenos: «sin rellenar» y «no contiene» no son lo mismo. Solo true si el restaurante lo confirmó.
ALTER TABLE dishes ADD COLUMN IF NOT EXISTS allergens_known boolean NOT NULL DEFAULT false;
UPDATE dishes SET allergens_known=true WHERE NOT allergens_known AND allergens<>'{}';

-- El modelo nuevo espera en borrador hasta que el restaurante lo aprueba. Se conserva el anterior para volver atrás.
ALTER TABLE dishes ADD COLUMN IF NOT EXISTS draft_model_id uuid REFERENCES media(id) ON DELETE SET NULL;
ALTER TABLE dishes ADD COLUMN IF NOT EXISTS draft_info jsonb;
ALTER TABLE dishes ADD COLUMN IF NOT EXISTS previous_model_id uuid REFERENCES media(id) ON DELETE SET NULL;
ALTER TABLE dishes ADD COLUMN IF NOT EXISTS previous_info jsonb;

-- Tapete impreso con marcadores: formato (A2, A3) y corrección si la impresora no lo sacó a su tamaño.
ALTER TABLE scans ADD COLUMN IF NOT EXISTS mat text;
ALTER TABLE scans ADD COLUMN IF NOT EXISTS mat_scale real;

-- Vajilla del local: se aprende sola con cada escaneo sobre el tapete y se reutiliza en los siguientes.
CREATE TABLE IF NOT EXISTS vajilla (
  id          bigserial PRIMARY KEY,
  name        text NOT NULL,
  width_cm    real NOT NULL CHECK (width_cm > 0),
  depth_cm    real NOT NULL CHECK (depth_cm > 0),
  height_cm   real NOT NULL CHECK (height_cm > 0),
  shape       jsonb NOT NULL,
  uses        integer NOT NULL DEFAULT 1,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE production_runs ADD COLUMN IF NOT EXISTS likeness smallint;
ALTER TABLE production_runs ADD COLUMN IF NOT EXISTS mat_error_mm real;

-- Quién hizo qué en el panel. Sin contenido de los formularios ni direcciones IP.
CREATE TABLE IF NOT EXISTS audit (
  id     bigserial PRIMARY KEY,
  at     timestamptz NOT NULL DEFAULT now(),
  actor  text NOT NULL,
  action text NOT NULL,
  target text
);
CREATE INDEX IF NOT EXISTS audit_at_idx ON audit (at);

-- Verificación en dos pasos (TOTP). El secreto se guarda cifrado con SESSION_SECRET.
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_secret text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_last bigint;

-- 0.19 · Acceso con Google. google_sub es el identificador fijo de la cuenta; el correo de Google solo se enseña.
ALTER TABLE users ADD COLUMN IF NOT EXISTS google_sub text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS google_email text;
CREATE UNIQUE INDEX IF NOT EXISTS users_google_idx ON users (google_sub) WHERE google_sub IS NOT NULL;

-- Avisos en el móvil: dispositivos donde cada persona los activó. Se borran con la cuenta.
CREATE TABLE IF NOT EXISTS push_subs (
  id         bigserial PRIMARY KEY,
  user_id    bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint   text NOT NULL UNIQUE,
  p256dh     text NOT NULL,
  auth       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 0.23 · Quién añadió cada plato: en la carta principal, un comercial solo ve y cambia los suyos. Los anteriores se
-- deducen del registro de actividad; sin autor, son de la administración.
ALTER TABLE dishes ADD COLUMN IF NOT EXISTS created_by bigint;
UPDATE dishes d SET created_by=u.id FROM audit a JOIN users u ON u.email=a.actor
  WHERE d.created_by IS NULL AND a.action='Añadió un plato'
    AND d.id=(SELECT x.id FROM dishes x WHERE x.created_at BETWEEN a.at-interval '5 seconds' AND a.at ORDER BY x.created_at DESC LIMIT 1);
