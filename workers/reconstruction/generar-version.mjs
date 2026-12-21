import {manifest} from './actualizaciones.mjs';
import {writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('.',import.meta.url));
writeFileSync(new URL('estable.json',import.meta.url),JSON.stringify(manifest(root),null,2)+'\n');
