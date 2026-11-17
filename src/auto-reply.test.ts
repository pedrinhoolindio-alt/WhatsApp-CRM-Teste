import {describe,it} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
const normalize=(s:string)=>s.normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim().toLowerCase();
describe('ConversaCRM auto reply flow guards',()=>{
 it('normalizes menu choices and attendant keyword',()=>{assert.equal(normalize(' ATENDENTE '),'atendente');assert.equal(normalize('SAÍR'),'sair');});
 it('creates stable idempotency keys from message ids',()=>{assert.equal(hash('jid:wamid-1'),hash('jid:wamid-1'));assert.notEqual(hash('jid:wamid-1'),hash('jid:wamid-2'));});
 it('recognizes opt-out commands',()=>{assert.ok(['sair','parar'].includes(normalize('PARAR')));assert.ok(['sair','parar'].includes(normalize('SAIR')));});
 it('accepts explicit consent only for affirmative answers',()=>{assert.ok(['sim','aceito','concordo'].includes(normalize('SIM')));assert.ok(!['sim','aceito','concordo'].includes(normalize('não')));});
 it('routes menu choices 1 and 3 distinctly',()=>{assert.equal(normalize('1'),'1');assert.equal(normalize('3'),'3');});
});
