// Importado primeiro pelo server.ts: a partir daqui, todo log do processo passa pelo filtro.
import { installSafeConsole, installSafeStream } from './safe-log.js';

installSafeConsole();
installSafeStream(process.stdout);
installSafeStream(process.stderr);
