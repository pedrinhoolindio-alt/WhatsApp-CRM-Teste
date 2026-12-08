// Carregado com NODE_OPTIONS=--import=... só nos testes: troca @whiskeysockets/baileys pelo
// dublê desta pasta no processo do servidor. Nada disso é usado fora dos testes.
import { register } from 'node:module';

register('./hooks.mjs', import.meta.url);
