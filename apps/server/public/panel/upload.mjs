// Cada sesión tiene un prefijo aleatorio. Nunca recuperar archivos de otro usuario o pestaña.
export async function temporaryFrames(){
  let db;
  try{
    db=await new Promise((resolve,reject)=>{
      const r=indexedDB.open('giq-capture-16',1);
      r.onupgradeneeded=()=>r.result.createObjectStore('jpeg');
      r.onsuccess=()=>resolve(r.result);
      r.onerror=r.onblocked=()=>reject(r.error);
    });
  }catch{/* Navegación privada o almacenamiento deshabilitado. */}
  const prefix=Date.now()+'-'+crypto.getRandomValues(new Uint32Array(4)).join('-')+'-';
  const memory=new Map();
  let bytes=0;
  const run=(mode,op)=>new Promise((resolve,reject)=>{
    const tx=db.transaction('jpeg',mode);
    tx.onabort=()=>reject(tx.error);
    const request=op(tx.objectStore('jpeg'));
    tx.oncomplete=()=>resolve(request.result);
  });
  if(db)await run('readwrite',s=>s.delete(IDBKeyRange.upperBound(String(Date.now()-7200000)))).catch(()=>{});
  return {
    async put(i,blob){
      if(db){
        try{await run('readwrite',s=>s.put(blob,prefix+i));return;}catch{/* cuota o formato Blob */}
      }
      if(bytes+blob.size>64*1024*1024)throw Error('Sin espacio temporal. Libera espacio en el teléfono y vuelve a intentarlo.');
      memory.set(i,blob);bytes+=blob.size;
    },
    async get(i){
      const value=memory.get(i)??(db&&await run('readonly',s=>s.get(prefix+i)));
      if(!value)throw Error('Falta una imagen local. Repite el escaneo.');
      return value;
    },
    async remove(i){
      if(memory.has(i)){bytes-=memory.get(i).size;memory.delete(i);}
      else if(db)await run('readwrite',s=>s.delete(prefix+i));
    },
    async close(){
      memory.clear();
      if(db){
        await run('readwrite',s=>s.delete(IDBKeyRange.bound(prefix,prefix+'~'))).catch(()=>{});
        db.close();
      }
    }
  };
}

export async function retryUpload(request,signal,notify,delay=1000){
  for(let attempt=0;;attempt++){
    signal.throwIfAborted();
    try{return await request();}
    catch(err){
      if(signal.aborted || (err.status && err.status<500 && ![408,429].includes(err.status)))throw err;
      notify();
      await new Promise((resolve,reject)=>{
        function stop(){clearTimeout(timer);reject(signal.reason);}
        const timer=setTimeout(()=>{signal.removeEventListener('abort',stop);resolve();},Math.min(15000,delay*2**Math.min(attempt,4)));
        signal.addEventListener('abort',stop,{once:true});
      });
    }
  }
}

// La cámara solo espera al almacenamiento local. Un único envío en vuelo mantiene el orden.
export function uploadQueue(store,send,progress,size=3){
  let written=0,sent=0,error;
  const controller=new AbortController();
  let chain=Promise.resolve();
  function enqueue(end){
    chain=chain.then(async()=>{
      if(error)return;
      const ids=Array.from({length:end-sent},(_,i)=>sent+i);
      const batch=await Promise.all(ids.map(i=>store.get(i)));
      const result=await retryUpload(()=>send(batch,sent,controller.signal),controller.signal,()=>progress(sent,true));
      if(result?.frames!==end)throw Error('El servidor no confirmó todas las imágenes.');
      sent=end;
      progress(sent,false);
      await Promise.all(ids.map(i=>store.remove(i)));
    }).catch(err=>{error=err;});
  }
  return {
    signal:controller.signal,
    cancel(){controller.abort(Error('Envío cancelado.'));},
    async add(blob){
      if(error)throw error;
      await store.put(written++,blob);
      if(written%size===0)enqueue(written);
    },
    async finish(){
      if(written%size)enqueue(written);
      await chain;
      if(error)throw error;
    },
    async close(){controller.abort();await chain;await store.close();}
  };
}
