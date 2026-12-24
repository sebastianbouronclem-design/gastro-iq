// Acceso a PostgreSQL. En producción: Neon (DATABASE_URL=postgres://...).
// En local y en pruebas: PGlite, un Postgres embebido (DATABASE_URL=pglite:./carpeta o pglite:memory).
import { readFile } from 'node:fs/promises';

import { AsyncLocalStorage } from 'node:async_hooks';

const context=new AsyncLocalStorage();
let impl=null;
let schema;
export const restaurant=()=>context.getStore()?.site;
export const inRestaurant=(site,fn)=>context.run({site},fn);
function namespace(site){
  const id=String(site.id);
  if(!/^[1-9][0-9]{0,18}$/.test(id))throw Error('Identificador de restaurante inválido');
  return 'giq_site_'+id;
}

export async function initDb(url){
  if(!url)throw Error('Falta DATABASE_URL');
  if(url.startsWith('pglite:')){
    const {PGlite}=await import('@electric-sql/pglite');
    const dir=url.slice(7);
    const db=dir==='memory'?new PGlite():new PGlite(dir);
    await db.waitReady;
    impl=db;
  }else{
    const {default:pg}=await import('pg');
    const pool=new pg.Pool({connectionString:url,max:4,idleTimeoutMillis:30000});
    pool.on('error',err=>console.error('[db]',err.message));
    impl={
      query:(sql,params)=>pool.query(sql,params),
      raw:(client,sql,params)=>(client||pool).query({text:sql,values:params,binary:true}),
      close:()=>pool.end(),
      async transaction(fn){
        const client=await pool.connect();
        let discard=false;
        try{
          await client.query('BEGIN');
          // Una transacción usa una sola conexión: las consultas van en fila aunque se pidan a la vez.
          let last=Promise.resolve();
          const inOrder=run=>{const r=last.then(run,run);last=r.catch(()=>{});return r;};
          const out=await fn({query:(sql,params)=>inOrder(()=>client.query(sql,params)),exec:sql=>inOrder(()=>client.query(sql)),
            raw:(sql,params)=>inOrder(()=>client.query({text:sql,values:params,binary:true}))});
          await last;
          await client.query('COMMIT');
          return out;
        }catch(err){
          try{await client.query('ROLLBACK');}catch{discard=true;}
          throw err;
        }finally{client.release(discard);}
      }
    };
  }
  schema=await readFile(new URL('./schema.sql',import.meta.url),'utf8');
  await impl.transaction(async client=>{
    await client.exec(`CREATE TABLE IF NOT EXISTS public.giq_restaurants(
      id bigserial PRIMARY KEY,slug text UNIQUE NOT NULL,name text NOT NULL,
      active boolean NOT NULL DEFAULT true, epoch integer NOT NULL DEFAULT 1,
      created_at timestamptz NOT NULL DEFAULT now());
      ALTER TABLE public.giq_restaurants ADD COLUMN IF NOT EXISTS motor_hash text;
      ALTER TABLE public.giq_restaurants ADD COLUMN IF NOT EXISTS signup_email text;
      CREATE UNIQUE INDEX IF NOT EXISTS giq_signup_email ON public.giq_restaurants(signup_email);
      ALTER TABLE public.giq_restaurants ADD COLUMN IF NOT EXISTS qr_key uuid NOT NULL DEFAULT gen_random_uuid();
      CREATE UNIQUE INDEX IF NOT EXISTS giq_restaurant_qr ON public.giq_restaurants(qr_key);
      SET LOCAL search_path TO public;`);
    await client.exec(schema);
  });
  const sites=await q('SELECT id FROM public.giq_restaurants');
  for(const site of sites)await inRestaurant(site,()=>tx(()=>context.getStore().client.exec(schema)));
}

// Una conexión por transacción. SET LOCAL caduca al confirmar o revertir.
// El esquema de cada restaurante no incluye public como alternativa.
export async function tx(fn){
  if(context.getStore()?.client)return fn();
  const site=restaurant();
  return impl.transaction(async client=>{
    await client.exec('SET LOCAL search_path TO '+(site?namespace(site):'public'));
    return context.run({site,client},fn);
  });
}

export async function provision(site,fn){
  const client=context.getStore()?.client;
  if(!client || restaurant())throw Error('Alta fuera de la transacción de plataforma');
  const name=namespace(site);
  await client.exec('CREATE SCHEMA '+name+'; SET LOCAL search_path TO '+name);
  await client.exec(schema);
  return context.run({site,client},fn);
}

export async function q(text,params=[]){
  const ctx=context.getStore();
  if(ctx?.site && !ctx.client)return tx(()=>q(text,params));
  const result=await (ctx?.client||impl).query(text,params);
  return result.rows;
}
/** Una columna bytea en binario: sin la copia en texto hexadecimal, que ocupa el doble de memoria. */
export async function bytesOf(text,params=[]){
  const ctx=context.getStore();
  if(ctx?.site && !ctx.client)return tx(()=>bytesOf(text,params));
  const result=ctx?.client?.raw ? await ctx.client.raw(text,params)
    : !ctx?.client && impl.raw ? await impl.raw(null,text,params)
    : await (ctx?.client||impl).query(text,params);
  const row=result.rows[0];
  return row?toBuffer(Object.values(row)[0]):null;
}
export async function one(text,params=[]){
  return (await q(text,params))[0]||null;
}

export async function getSetting(key) {
  const row = await one('SELECT value FROM settings WHERE key = $1', [key]);
  return row ? row.value : null;
}

export async function setSetting(key, value) {
  await q('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [key, value]);
}

export async function deleteSetting(key) {
  await q('DELETE FROM settings WHERE key = $1', [key]);
}

export async function closeDb() {
  if (impl) await impl.close();
  impl = null;
}

// PGlite devuelve Uint8Array y pg devuelve Buffer: se normaliza a Buffer.
export const toBuffer = (bytes) => (Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes));
