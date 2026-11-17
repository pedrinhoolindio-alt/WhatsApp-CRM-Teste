import {describe,it} from 'node:test';
import assert from 'node:assert/strict';
import {AutoReplyBot} from './auto-reply.js';

class MemoryFirestore {
  data = new Map<string, any>();
  collection(name:string) {
    const db=this;
    const ref=(id:string)=>({
      key:name+'/'+id,
      get:async()=>({exists:db.data.has(name+'/'+id),data:()=>db.data.get(name+'/'+id)}),
      set:async(value:any,options?:any)=>db.data.set(name+'/'+id,options?.merge?{...(db.data.get(name+'/'+id)||{}),...value}:value)
    });
    const query:any={
      doc:(id:string)=>ref(id||'generated'),
      where:(field:string,_op:string,value:any)=>({...query, _filter:(row:any)=>row[field]===value}),
      orderBy:()=>query,
      limit:()=>query,
      get:async()=>({docs:[...db.data.entries()].filter(([key,row])=>key.startsWith(name+'/')&&(!query._filter||query._filter(row))).map(([key,row])=>({id:key.slice(name.length+1),data:()=>row}))})
    };
    return query;
  }
  async runTransaction(fn:any) {
    const writes:any[]=[];
    const tx={get:(ref:any)=>ref.get(),set:(ref:any,value:any,options:any)=>writes.push({ref,value,options})};
    const result=await fn(tx);
    for(const w of writes) await w.ref.set(w.value,w.options);
    return result;
  }
}
const flush=()=>new Promise<void>(resolve=>setImmediate(resolve));
describe('ConversaCRM auto reply — fluxo completo',()=>{
  it('executa menu, pedido de teste, consentimento explícito e grava lead',async()=>{
    const oldTimeout=globalThis.setTimeout,oldClear=globalThis.clearTimeout,oldNow=Date.now;
    let clock=Date.now(),sent:string[]=[];
    (globalThis as any).setTimeout=(fn:()=>void)=>{queueMicrotask(fn);return 1;};
    (globalThis as any).clearTimeout=()=>{};
    Date.now=()=>{clock+=11000;return clock;};
    try{
      const db=new MemoryFirestore();
      const bot=new AutoReplyBot(db as any,async(_jid,_phone,text)=>{sent.push(text);return 'bot-'+sent.length;},()=>false,()=>{});
      await bot.saveSettings({enabled:true});
      const base={jid:'5511999999999@s.whatsapp.net',phone:'5511999999999'};
      await bot.inbound({...base,text:'Olá',messageId:'m1'});await flush();
      assert.match(sent.at(-1)||'',/1 – Quero testar/);
      await bot.inbound({...base,text:'1',messageId:'m2'});await flush();assert.match(sent.at(-1)||'',/Qual é o seu nome/);
      await bot.inbound({...base,text:'Maria Silva',messageId:'m3'});await flush();assert.match(sent.at(-1)||'',/e-mail/);
      await bot.inbound({...base,text:'maria@example.com',messageId:'m4'});await flush();assert.match(sent.at(-1)||'',/Responda SIM/);
      await bot.inbound({...base,text:'SIM',messageId:'m5'});await flush();assert.match(sent.at(-1)||'',/Pedido recebido/);
      const leads=[...db.data.entries()].filter(([key])=>key.startsWith('bot_leads/')).map(([,value])=>value);
      assert.equal(leads.length,1);assert.equal(leads[0].consent,true);assert.equal(leads[0].origin,'whatsapp_bot');assert.equal(leads[0].email,'maria@example.com');
    }finally{globalThis.setTimeout=oldTimeout;globalThis.clearTimeout=oldClear;Date.now=oldNow;}
  });
  it('encaminha a opção 3 e pausa o bot para a conversa',async()=>{
    const db=new MemoryFirestore();let sent:string[]=[];
    const oldTimeout=globalThis.setTimeout,oldClear=globalThis.clearTimeout,oldNow=Date.now;let clock=Date.now();
    (globalThis as any).setTimeout=(fn:()=>void)=>{queueMicrotask(fn);return 1;};(globalThis as any).clearTimeout=()=>{};Date.now=()=>{clock+=11000;return clock;};
    try{
      const bot=new AutoReplyBot(db as any,async(_j,_p,text)=>{sent.push(text);return 'out-'+sent.length;},()=>false,()=>{});
      await bot.saveSettings({enabled:true});const base={jid:'5511888888888@s.whatsapp.net',phone:'5511888888888'};
      await bot.inbound({...base,text:'Oi',messageId:'a1'});await flush();
      await bot.inbound({...base,text:'3',messageId:'a2'});await flush();
      assert.match(sent.at(-1)||'',/encaminhar/);
      const state=[...db.data.entries()].find(([key])=>key.startsWith('bot_conversations/'))?.[1];
      assert.equal(state.stage,'handoff');assert.equal(state.paused,true);
    }finally{globalThis.setTimeout=oldTimeout;globalThis.clearTimeout=oldClear;Date.now=oldNow;}
  });
  it('persiste SAIR e ignora mensagens posteriores',async()=>{
    const db=new MemoryFirestore();let sent:string[]=[];
    const oldTimeout=globalThis.setTimeout,oldClear=globalThis.clearTimeout,oldNow=Date.now;let clock=Date.now();
    (globalThis as any).setTimeout=(fn:()=>void)=>{queueMicrotask(fn);return 1;};(globalThis as any).clearTimeout=()=>{};Date.now=()=>{clock+=11000;return clock;};
    try{
      const bot=new AutoReplyBot(db as any,async(_j,_p,text)=>{sent.push(text);return 'out-'+sent.length;},()=>false,()=>{});
      await bot.saveSettings({enabled:true});const base={jid:'5511777777777@s.whatsapp.net',phone:'5511777777'};
      await bot.inbound({...base,text:'Olá',messageId:'s1'});await flush();const count=sent.length;
      await bot.inbound({...base,text:'SAIR',messageId:'s2'});await flush();
      const afterOptout=sent.length;
      await bot.inbound({...base,text:'Oi de novo',messageId:'s3'});await flush();
      assert.ok(afterOptout>=count);assert.equal(sent.length,afterOptout);
      assert.equal([...db.data.keys()].filter(key=>key.startsWith('bot_optouts/')).length,1);
    }finally{globalThis.setTimeout=oldTimeout;globalThis.clearTimeout=oldClear;Date.now=oldNow;}
  });
  it('não processa duas vezes o mesmo ID de mensagem',async()=>{
    const db=new MemoryFirestore();let sent:string[]=[];
    const oldTimeout=globalThis.setTimeout,oldClear=globalThis.clearTimeout,oldNow=Date.now;let clock=Date.now();
    (globalThis as any).setTimeout=(fn:()=>void)=>{queueMicrotask(fn);return 1;};(globalThis as any).clearTimeout=()=>{};Date.now=()=>{clock+=11000;return clock;};
    try{
      const bot=new AutoReplyBot(db as any,async(_j,_p,text)=>{sent.push(text);return 'out-'+sent.length;},()=>false,()=>{});
      await bot.saveSettings({enabled:true});const base={jid:'5511666666666@s.whatsapp.net',phone:'5511666666'};
      await bot.inbound({...base,text:'Olá',messageId:'dup-1'});await flush();const count=sent.length;
      await bot.inbound({...base,text:'Olá',messageId:'dup-1'});await flush();
      assert.equal(sent.length,count);
    }finally{globalThis.setTimeout=oldTimeout;globalThis.clearTimeout=oldClear;Date.now=oldNow;}
  });
  it('não trata a mensagem enviada pelo próprio bot como intervenção humana',async()=>{
    const db=new MemoryFirestore();
    const oldTimeout=globalThis.setTimeout,oldClear=globalThis.clearTimeout,oldNow=Date.now;
    let clock=Date.now();
    (globalThis as any).setTimeout=(fn:()=>void)=>{queueMicrotask(fn);return 1;};
    (globalThis as any).clearTimeout=()=>{};
    Date.now=()=>{clock+=11000;return clock;};
    try{
      const bot=new AutoReplyBot(db as any,async()=> 'bot-outgoing-message-id',()=>false,()=>{});
      await bot.saveSettings({enabled:true});
      await bot.inbound({jid:'5511555555555@s.whatsapp.net',phone:'5511555555555',text:'Olá',messageId:'human-inbound-1'});
      await flush();
      assert.equal(bot.shouldTreatAsHumanMessage('5511555555555@s.whatsapp.net','bot-outgoing-message-id'),false);
      assert.equal(bot.shouldTreatAsHumanMessage('5511555555555@s.whatsapp.net','human-outgoing-message-id'),true);
    }finally{globalThis.setTimeout=oldTimeout;globalThis.clearTimeout=oldClear;Date.now=oldNow;}
  });

});
