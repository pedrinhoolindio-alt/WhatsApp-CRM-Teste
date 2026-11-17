import {createHash} from 'node:crypto';
import type {Firestore} from 'firebase-admin/firestore';
const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
const norm=(s:string)=>s.normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim().toLowerCase();
const today=()=>new Date().toISOString().slice(0,10);
const defaults={enabled:false,welcome:'Olá! Seja bem-vindo(a) ao Quasar Play. 😊',menu:'Como podemos ajudar?\n\n1 – Quero testar\n2 – Já sou cliente\n3 – Falar com atendente',support:'Confira sua conexão com a internet e reinicie o aplicativo. Se o problema continuar, digite 3 para falar com um atendente.',consent:'Podemos utilizar seu nome, e-mail e WhatsApp para atender seu pedido de acesso? Responda SIM para concordar ou NÃO para cancelar.',consentAccepted:'Obrigado! Seu consentimento foi registrado.',leadReceived:'Pedido recebido! Assim que for liberado, você recebe o acesso por aqui.',handoff:'Certo! Vou encaminhar sua conversa para um atendente. Aguarde, por favor.'};
type State={stage:string;name?:string;email?:string;lastInteractionAt:number;lastAutoReplyAt:number;dailyDate:string;dailyCount:number;invalidCount:number;paused:boolean;pauseReason?:string;processedIds:string[];pendingToken?:string};
export class AutoReplyBot{
 private states;private leads;private optouts;private settings;private timers=new Map<string,ReturnType<typeof setTimeout>>();private sending=new Set<string>();private botMessageIds=new Set<string>();
 constructor(private db:Firestore,private send:(jid:string,phone:string,text:string)=>Promise<string>,private assigned:(jid:string)=>boolean,private notify:(event:string,data:any)=>void){this.states=db.collection('bot_conversations');this.leads=db.collection('bot_leads');this.optouts=db.collection('bot_optouts');this.settings=db.collection('bot_settings').doc('global');}
 async getSettings(){const s=await this.settings.get();return {...defaults,...(s.data()||{})};}
 async saveSettings(input:any){const current=await this.getSettings();const next={...current,...input};for(const k of ['welcome','menu','support','consent','consentAccepted','leadReceived','handoff'])next[k]=String(next[k]||defaults[k as keyof typeof defaults]).slice(0,2000);next.enabled=Boolean(next.enabled);await this.settings.set(next,{merge:true});return next;}
 async listLeads(){const [l,h]=await Promise.all([this.leads.orderBy('createdAt','desc').limit(200).get(),this.states.where('stage','==','handoff').limit(200).get()]);return {leads:l.docs.map(d=>d.data()),handoffs:h.docs.map(d=>({id:d.id,...d.data()}))};}
 isBotSendInProgress(jid:string){return this.sending.has(jid);} isBotMessage(id:string){return this.botMessageIds.delete(id);} shouldTreatAsHumanMessage(jid:string,id:string){if(this.isBotMessage(id)||this.isBotSendInProgress(jid))return false;return true;}
 private ref(jid:string){return this.states.doc(hash(jid));}
 private optout(jid:string,phone:string){return this.optouts.doc(hash(phone.replace(/\D/g,'')||jid));}
 private cancel(jid:string){const t=this.timers.get(jid);if(t)clearTimeout(t);this.timers.delete(jid);}
 async humanIntervened(jid:string){this.cancel(jid);await this.ref(jid).set({paused:true,pauseReason:'human',pendingToken:''},{merge:true}).catch(e=>console.error('[bot] pause failed',e));}
 async inbound(x:{jid:string;phone:string;text:string;messageId:string}){
  const cfg=await this.getSettings();if(!cfg.enabled||this.assigned(x.jid))return;
  if((await this.optout(x.jid,x.phone).get()).exists)return;
  const now=Date.now(),ref=this.ref(x.jid);
  const result=await this.db.runTransaction(async tx=>{
   const snap=await tx.get(ref);let s=(snap.data()||{stage:'menu',lastInteractionAt:0,lastAutoReplyAt:0,dailyDate:today(),dailyCount:0,invalidCount:0,paused:false,processedIds:[]}) as State;
   if(s.processedIds?.includes(x.messageId))return null;const v=norm(x.text);if((s.paused||s.stage==='handoff')&&v!=='sair'&&v!=='parar')return null;
   if(s.lastInteractionAt&&now-s.lastInteractionAt>12*3600000)s={stage:'menu',lastInteractionAt:0,lastAutoReplyAt:s.lastAutoReplyAt||0,dailyDate:today(),dailyCount:0,invalidCount:0,paused:false,processedIds:[]};
   if(s.dailyDate!==today()){s.dailyDate=today();s.dailyCount=0;}if(s.dailyCount>=5&&v!=='sair'&&v!=='parar')return null;
   let reply='',lead:any=null;
   if(v==='sair'||v==='parar'){tx.set(this.optout(x.jid,x.phone),{jid:x.jid,phone:x.phone,optedOutAt:new Date(now).toISOString(),source:'whatsapp'});s.paused=true;s.pauseReason='optout';s.stage='done';reply='Tudo certo. Você não receberá mais respostas automáticas por aqui.';}
   else if(s.stage==='menu'){
    if(!snap.exists||!s.lastInteractionAt){reply=cfg.welcome+'\n\n'+cfg.menu;}
    else if(v==='1'){s.stage='name';reply='Perfeito! Qual é o seu nome?';}
    else if(v==='2'){s.stage='support';reply=cfg.support;}
    else if(v==='3'||v.includes('atendente')){s.stage='handoff';s.paused=true;s.pauseReason='handoff';reply=cfg.handoff;}
    else if((s.invalidCount||0)<1){s.invalidCount++;reply=cfg.menu;}
    else{s.stage='handoff';s.paused=true;s.pauseReason='handoff';reply=cfg.handoff;}
   }else if(s.stage==='name'){if(x.text.trim().length<2)reply='Pode informar seu nome novamente?';else{s.name=x.text.trim().slice(0,100);s.stage='email';reply='Obrigado! Agora informe seu melhor e-mail.';}}
   else if(s.stage==='email'){if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x.text.trim()))reply='E-mail inválido. Pode conferir e enviar novamente?';else{s.email=x.text.trim().toLowerCase();s.stage='consent';reply=cfg.consent;}}
   else if(s.stage==='consent'){if(['sim','aceito','concordo'].includes(v)){const at=new Date(now).toISOString();lead={id:hash(x.jid+':'+s.email),name:s.name||'',email:s.email||'',phone:x.phone,jid:x.jid,consent:true,consentAt:at,origin:'whatsapp_bot',createdAt:at,status:'requested'};tx.set(this.leads.doc(lead.id),lead,{merge:true});s.stage='done';reply=cfg.consentAccepted+'\n\n'+cfg.leadReceived;}else if(v==='nao'||v==='não'){s.stage='done';s.paused=true;s.pauseReason='consent_declined';reply='Tudo bem. Seu pedido não foi registrado.';}else reply='Responda SIM para concordar ou NÃO para cancelar.';}
   else if(s.stage==='support'){if(v==='3'||v.includes('atendente')){s.stage='handoff';s.paused=true;s.pauseReason='handoff';reply=cfg.handoff;}else if((s.invalidCount||0)<1){s.invalidCount=(s.invalidCount||0)+1;reply=cfg.support;}else{s.stage='handoff';s.paused=true;s.pauseReason='handoff';reply=cfg.handoff;}}
   else if(s.stage==='done'){if(v==='3'||v.includes('atendente')){s.stage='handoff';s.paused=true;s.pauseReason='handoff';reply=cfg.handoff;}else return null;}
   else return null;
   s.lastInteractionAt=now;s.processedIds=[...(s.processedIds||[]).slice(-99),x.messageId];s.pendingToken=reply?hash(x.messageId+':'+now):'';tx.set(ref,s,{merge:true});return reply?{reply,token:s.pendingToken,lead,handoff:s.stage==='handoff'}:null;
  });
  if(!result)return;if(result.lead)this.notify('bot:lead-created',result.lead);if(result.handoff)this.notify('bot:handoff',{jid:x.jid,phone:x.phone,status:'aguardando_humano'});
  this.cancel(x.jid);const token=result.token;const delay=3000+Math.floor(Math.random()*5001);this.timers.set(x.jid,setTimeout(()=>void this.deliver(x.jid,x.phone,result.reply,token),delay));
 }
 private async deliver(jid:string,phone:string,text:string,token:string){this.timers.delete(jid);if(this.assigned(jid))return;const ref=this.ref(jid),now=Date.now();const result=await this.db.runTransaction(async tx=>{const snap=await tx.get(ref);if(!snap.exists)return false;const s=snap.data() as State;if(s.pendingToken!==token)return false;const count=s.dailyDate===today()?s.dailyCount||0:0;if(count>=5)return false;const wait=10000-(now-(s.lastAutoReplyAt||0));if(wait>0)return wait;tx.set(ref,{dailyDate:today(),dailyCount:count+1,lastAutoReplyAt:now,pendingToken:''},{merge:true});return true;});if(typeof result==='number'){this.timers.set(jid,setTimeout(()=>void this.deliver(jid,phone,text,token),result+25));return;}if(!result)return;this.sending.add(jid);try{const id=await this.send(jid,phone,text);if(id)this.botMessageIds.add(id);}catch(e){console.error('[bot] send failed',e);}finally{this.sending.delete(jid);}}
}