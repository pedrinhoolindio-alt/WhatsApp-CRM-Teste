import React, { useState } from 'react';
import { MessageCircle, Instagram, ChartNoAxesCombined, MessagesSquare, Bot, LockKeyhole, Mail, Eye, EyeOff, ArrowRight, ShieldCheck, Sparkles } from 'lucide-react';

type Props = {
 email:string; password:string; code:string; codeField:{show:boolean;required:boolean;label:string;pattern?:string};
 error:string; busy:boolean; onSubmit:(event:React.FormEvent)=>void;
 setEmail:(value:string)=>void; setPassword:(value:string)=>void; setCode:(value:string)=>void;
};
const demos = [
 {id:'whatsapp',title:'WhatsApp',sub:'Conversas que viram oportunidades',tone:'#20c987',icon:'wa'},
 {id:'instagram',title:'Instagram',sub:'Relacionamento e engajamento',tone:'#d66be8',icon:'ig'},
 {id:'dashboard',title:'Dashboard',sub:'Indicadores em uma visão',tone:'#48a9f5',icon:'dash'},
 {id:'messages',title:'Mensagens',sub:'Todos os canais em um só lugar',tone:'#9a8aff',icon:'msg'},
 {id:'ai',title:'Inteligência artificial',sub:'Assistência para cada atendimento',tone:'#d0a0ff',icon:'ai'}
];
function Mark({id}:{id:string}) {
 if(id==='wa') return <svg viewBox="0 0 32 32" aria-label="WhatsApp"><path d="M16 3.1a12.1 12.1 0 0 0-10.4 18.3L4.1 28l6.8-1.8A12.1 12.1 0 1 0 16 3.1Z" fill="none" stroke="currentColor" strokeWidth="2.2"/><path d="M11.2 9.8c-.7.4-1.3 1.5-1.1 2.6.4 2.7 4.2 7.1 7.7 8.2 1.5.5 3.2-.2 3.8-1.6l-3-2-1.8 1.2c-1.8-.8-3.1-2-3.8-3.7l1.1-1.7-1.8-3Z" fill="currentColor"/></svg>;
 if(id==='ig') return <Instagram size={29}/>;
 if(id==='dash') return <ChartNoAxesCombined size={29}/>;
 if(id==='msg') return <MessagesSquare size={29}/>;
 return <Bot size={29}/>;
}
export function LoginExperience(p:Props) {
 const [active,setActive]=useState<string|null>(null);
 const [showPassword,setShowPassword]=useState(false);
 const selected=demos.find(x=>x.id===active);
 return <main className="pulse-login">
 <style>{`
 .pulse-login{min-height:100vh;display:grid;place-items:center;padding:34px 4vw;color:#f4f6fa;background:radial-gradient(ellipse at 77% 13%,#19334a 0,transparent 38%),radial-gradient(ellipse at 8% 92%,#482513 0,transparent 35%),linear-gradient(135deg,#080d14,#101925 58%,#080c12);font-family:Inter,Manrope,system-ui,sans-serif;overflow:hidden}
 .pulse-login *{box-sizing:border-box}.pulse-login__grid{width:min(1180px,100%);display:grid;grid-template-columns:minmax(310px,.78fr) minmax(440px,1.22fr);gap:clamp(25px,5vw,68px);align-items:center}
 .pulse-login__form{position:relative;z-index:1;padding:clamp(25px,3vw,38px);border-radius:22px;background:linear-gradient(145deg,#202a36f2,#111923f5);border:1px solid #ffffff24;border-left:3px solid #ef873d;box-shadow:0 25px 75px #0008,inset 0 1px #ffffff18}
 .pulse-login__brand{display:flex;align-items:center;gap:12px;margin-bottom:30px}.pulse-login__brandmark{width:43px;height:43px;display:grid;place-items:center;border-radius:13px;background:linear-gradient(145deg,#ffb46e,#d65c20);color:#fff;font-weight:950;font-size:25px;box-shadow:0 6px 18px #d65c2055}.pulse-login__brandname{font-size:27px;font-weight:950;letter-spacing:-1.4px}.pulse-login__brandname span{color:#f18b45}
 .pulse-login__eyebrow{font-size:10px;letter-spacing:2px;color:#d6a47d}.pulse-login__title{font-size:clamp(25px,2.6vw,34px);line-height:1.13;letter-spacing:-1px;font-weight:850;margin:0}.pulse-login__tag{color:#f1a16a;font-size:14px;margin:12px 0 28px}
 .pulse-login__label{display:block;font-size:11px;font-weight:750;letter-spacing:1px;color:#bdc8d4;margin:16px 0 7px}.pulse-login__inputwrap{position:relative}.pulse-login__input{width:100%;height:48px;border:1px solid #526171;border-radius:10px;background:#0b121b;color:#fff;padding:0 14px;font:inherit;outline:none}.pulse-login__input:focus{border-color:#ef9a5e;box-shadow:0 0 0 3px #ef873d20}.pulse-login__eye{position:absolute;right:12px;top:12px;border:0;background:none;color:#9eacba;cursor:pointer}
 .pulse-login__meta{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:13px;color:#aebac7;font-size:12px}.pulse-login__submit{width:100%;height:49px;margin-top:22px;border:1px solid #ffbd8c;border-radius:11px;background:linear-gradient(110deg,#ffad62,#d75d20);color:#fff;font-weight:850;font-size:15px;cursor:pointer;box-shadow:0 7px 20px #d65c2038;transition:transform .2s,filter .2s}.pulse-login__submit:hover{transform:translateY(-2px);filter:brightness(1.08)}.pulse-login__submit:disabled{opacity:.65;cursor:wait}
 .pulse-login__secure{display:flex;justify-content:center;gap:24px;margin-top:24px;color:#aab6c2;font-size:10px}.pulse-login__secure span{display:flex;align-items:center;gap:6px}.pulse-login__secure svg{color:#efa16b}
 .pulse-login__right{position:relative;min-width:0}.pulse-login__sectionhead{display:flex;justify-content:space-between;align-items:center;margin-bottom:15px;color:#aab7c5;font-size:10px;letter-spacing:1.8px}.pulse-login__online{color:#72d9a8;letter-spacing:.5px}
 .pulse-login__cards{display:grid;grid-template-columns:1fr 1fr;gap:13px}.pulse-login__card{position:relative;min-height:145px;padding:18px;border:1px solid #ffffff20;border-radius:17px;background:linear-gradient(145deg,#ffffff13,#ffffff06);backdrop-filter:blur(12px);box-shadow:0 12px 28px #0003,inset 0 1px #ffffff16;cursor:pointer;transition:transform .3s,border-color .3s,box-shadow .3s;outline:none}.pulse-login__card:hover,.pulse-login__card:focus-visible,.pulse-login__card[aria-expanded=true]{transform:translateY(-3px);border-color:var(--tone);box-shadow:0 12px 34px #0005,0 0 20px color-mix(in srgb,var(--tone) 18%,transparent),inset 0 1px #ffffff28}
 .pulse-login__cardhead{display:flex;align-items:center;gap:11px}.pulse-login__icon{width:44px;height:44px;display:grid;place-items:center;border-radius:13px;background:color-mix(in srgb,var(--tone) 14%,#ffffff08);color:var(--tone)}.pulse-login__icon svg{width:28px;height:28px}.pulse-login__cardtitle{font-size:15px;font-weight:800}.pulse-login__sub{font-size:11px;color:#aebbc8;margin-top:4px}.pulse-login__hint{font-size:10px;color:#9eacba;margin-top:19px}.pulse-login__wide{grid-column:1/-1;min-height:112px}
 .pulse-login__panel{position:absolute;z-index:5;left:50%;top:50%;width:min(690px,calc(100% + 20px));min-height:300px;transform:translate(-50%,-47%) scale(.94);opacity:0;visibility:hidden;pointer-events:none;transition:opacity .28s ease,transform .48s cubic-bezier(.2,.8,.2,1),visibility .48s;border:1px solid color-mix(in srgb,var(--tone) 65%,#ffffff);border-radius:20px;background:linear-gradient(125deg,#111e2ceF,#172a3de8 60%,#101a28ed);backdrop-filter:blur(22px);box-shadow:0 24px 65px #000b,0 0 28px color-mix(in srgb,var(--tone) 20%,transparent),inset 0 1px #ffffff28;overflow:hidden}
 .pulse-login__panel.is-open{opacity:1;visibility:visible;pointer-events:auto;transform:translate(-50%,-50%) scale(1)}.pulse-login__paneltop{display:flex;justify-content:space-between;align-items:center;padding:14px 18px;border-bottom:1px solid #ffffff20;font-size:12px;font-weight:800}.pulse-login__panelbody{display:grid;grid-template-columns:1fr 1fr;gap:18px;padding:18px;align-items:center}.pulse-login__photo{width:100%;height:225px;object-fit:cover;border-radius:14px;border:1px solid #ffffff35}.pulse-login__bubble{padding:11px 13px;border-radius:12px;background:#ffffff12;border:1px solid #ffffff10;font-size:12px;line-height:1.5;margin:8px 0}.pulse-login__bubble--reply{background:#075e48;margin-left:12%}.pulse-login__typing{font-size:11px;color:#69ddb0;padding:5px;animation:pulseTyping 1s infinite}.pulse-login__miniStats{display:grid;grid-template-columns:1fr 1fr;gap:12px}.pulse-login__stat{padding:15px;border-radius:13px;background:#ffffff0c;border:1px solid #ffffff16}.pulse-login__stat b{display:block;font-size:25px}.pulse-login__bar{height:7px;border-radius:9px;background:linear-gradient(90deg,#ef873d,#ffbd79);margin-top:10px}
 .pulse-login__panelContent>*{opacity:0;transform:translateY(10px);filter:blur(3px)}.pulse-login__panel.is-open .pulse-login__panelContent>*{animation:pulseReveal .48s ease forwards}.pulse-login__panel.is-open .pulse-login__panelContent>*:nth-child(2){animation-delay:.12s}.pulse-login__panel.is-open .pulse-login__panelContent>*:nth-child(3){animation-delay:.24s}
 @keyframes pulseReveal{to{opacity:1;transform:translateY(0);filter:blur(0)}}@keyframes pulseTyping{50%{opacity:.35}}
 @media(max-width:850px){.pulse-login__grid{grid-template-columns:1fr;max-width:560px}.pulse-login__form{order:0}.pulse-login__right{order:1}.pulse-login__panel{position:fixed;top:50%;left:50%;width:calc(100vw - 28px);max-width:650px;z-index:20}.pulse-login__photo{height:170px}}
 @media(max-width:480px){.pulse-login{padding:18px 12px}.pulse-login__cards{gap:9px}.pulse-login__card{padding:13px;min-height:135px}.pulse-login__cardtitle{font-size:13px}.pulse-login__sub{font-size:10px}.pulse-login__panelbody{padding:12px;gap:10px}.pulse-login__photo{height:145px}.pulse-login__bubble{font-size:10px;padding:8px}.pulse-login__secure{gap:12px}}
 @media(prefers-reduced-motion:reduce){.pulse-login *{animation:none!important;transition:none!important}}
 `}</style>
 <div className="pulse-login__grid">
  <form className="pulse-login__form" onSubmit={p.onSubmit}>
   <div className="pulse-login__brand"><div className="pulse-login__brandmark">P</div><div className="pulse-login__brandname">PULSE<span>CRM</span></div></div>
   <div className="pulse-login__eyebrow">GESTÃO INTELIGENTE DE ATENDIMENTOS</div>
   <h1 className="pulse-login__title">Bem-vindo ao seu<br/>centro de atendimento.</h1>
   <p className="pulse-login__tag">Conecte. Atenda. Encante.</p>
   <label className="pulse-login__label" htmlFor="pulse-email">E-MAIL OU USUÁRIO</label>
   <div className="pulse-login__inputwrap"><Mail size={17} style={{position:'absolute',left:13,top:15,color:'#8795a4'}}/><input id="pulse-email" className="pulse-login__input" style={{paddingLeft:40}} type="email" required autoComplete="username" value={p.email} onChange={e=>p.setEmail(e.target.value)}/></div>
   <label className="pulse-login__label" htmlFor="pulse-password">SENHA</label>
   <div className="pulse-login__inputwrap"><LockKeyhole size={17} style={{position:'absolute',left:13,top:15,color:'#8795a4'}}/><input id="pulse-password" className="pulse-login__input" style={{paddingLeft:40,paddingRight:42}} type={showPassword?'text':'password'} required autoComplete="current-password" value={p.password} onChange={e=>p.setPassword(e.target.value)}/><button type="button" className="pulse-login__eye" onClick={()=>setShowPassword(v=>!v)} aria-label={showPassword?'Ocultar senha':'Mostrar senha'}>{showPassword?<EyeOff size={17}/>:<Eye size={17}/>}</button></div>
   {p.codeField.show&&<><label className="pulse-login__label" htmlFor="crm-totp">{p.codeField.label}</label><input id="crm-totp" className="pulse-login__input" type="text" required={p.codeField.required} inputMode="numeric" autoComplete="one-time-code" pattern={p.codeField.pattern} maxLength={6} placeholder="000000" value={p.code} onChange={e=>p.setCode(e.target.value.replace(/\D/g,'').slice(0,6))}/></>}
   <div className="pulse-login__meta"><span><ShieldCheck size={14} style={{display:'inline',verticalAlign:'middle',marginRight:5}}/>Acesso protegido</span><span>Ambiente seguro</span></div>
   {p.error&&<p role="alert" style={{color:'#ff9999',fontSize:12}}>{p.error}</p>}
   <button className="pulse-login__submit" type="submit" disabled={p.busy}>{p.busy?'Autenticando...':'Entrar na plataforma'} <ArrowRight size={17} style={{display:'inline',verticalAlign:'middle',marginLeft:8}}/></button>
   <div className="pulse-login__secure"><span><ShieldCheck size={14}/> Seguro</span><span><Sparkles size={14}/> Inteligente</span><span><LockKeyhole size={14}/> Privado</span></div>
  </form>
  <section className="pulse-login__right">
   <div className="pulse-login__sectionhead"><span>EXPERIÊNCIA PULSE</span><span className="pulse-login__online">● SISTEMA ONLINE</span></div>
   <div className="pulse-login__cards">
    {demos.map((d,i)=><article key={d.id} className={'pulse-login__card '+(i===4?'pulse-login__wide':'')} style={{'--tone':d.tone} as React.CSSProperties} tabIndex={0} aria-expanded={active===d.id} onMouseEnter={()=>setActive(d.id)} onMouseLeave={()=>setActive(null)} onFocus={()=>setActive(d.id)} onBlur={()=>setActive(null)} onClick={()=>setActive(v=>v===d.id?null:d.id)}>
     <div className="pulse-login__cardhead"><div className="pulse-login__icon"><Mark id={d.icon}/></div><div><div className="pulse-login__cardtitle">{d.title}</div><div className="pulse-login__sub">{d.sub}</div></div></div><div className="pulse-login__hint">Passe o mouse para explorar ↗</div>
    </article>)}
   </div>
   <div className={'pulse-login__panel '+(selected?'is-open':'')} style={{'--tone':selected?.tone||'#55bde8'} as React.CSSProperties} onMouseEnter={()=>selected&&setActive(selected.id)} onMouseLeave={()=>setActive(null)}>
    <div className="pulse-login__paneltop"><span>{selected?.title||'PULSE CRM'} · VISÃO INTERATIVA</span><span style={{color:selected?.tone}}>● ONLINE</span></div>
    {selected&&<div className="pulse-login__panelbody pulse-login__panelContent">
     {selected.id==='whatsapp'||selected.id==='instagram'?<><img className="pulse-login__photo" src={selected.id==='whatsapp'?'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=700&h=800&fit=crop&crop=faces':'https://images.unsplash.com/photo-1524504388940-b1c1722653e1?w=700&h=800&fit=crop&crop=faces'} alt="Retrato fotográfico de cliente"/><div><div className="pulse-login__bubble">{selected.id==='whatsapp'?'Olá! Gostaria de conhecer os cursos disponíveis.':'Adorei a publicação! Como faço para saber mais?'}</div><div className="pulse-login__bubble pulse-login__bubble--reply">{selected.id==='whatsapp'?'Olá! Posso ajudar você a encontrar a melhor opção.':'Que bom ter você por aqui! Vamos conversar?'}</div><div className="pulse-login__typing">● ● ● Digitando uma resposta...</div></div></>:selected.id==='dashboard'?<><div className="pulse-login__miniStats"><div className="pulse-login__stat"><small>Atendimentos hoje</small><b>1.248</b><span style={{color:'#68d9a8',fontSize:11}}>+12% no período</span></div><div className="pulse-login__stat"><small>Satisfação</small><b>96%</b><span style={{color:'#68d9a8',fontSize:11}}>Indicador demonstrativo</span></div></div><div><div className="pulse-login__stat"><small>Performance de atendimento</small><div className="pulse-login__bar" style={{width:'88%'}}/><small style={{display:'block',marginTop:8}}>Visão consolidada dos canais</small></div></div></>:selected.id==='messages'?<><div><div className="pulse-login__bubble">WhatsApp <b style={{float:'right'}}>2 novas</b></div><div className="pulse-login__bubble">Instagram <b style={{float:'right'}}>1 menção</b></div><div className="pulse-login__bubble">Chat do site <b style={{float:'right'}}>Online</b></div></div><div><div className="pulse-login__bubble">Todas as conversas reunidas em uma única central.</div><div className="pulse-login__typing">● Sincronização demonstrativa</div></div></>:<><div style={{display:'grid',placeItems:'center',minHeight:210}}><div style={{width:100,height:100,borderRadius:'50%',display:'grid',placeItems:'center',background:'radial-gradient(circle,#d7c1ff,#7053a8 65%,#26304a)',boxShadow:'0 0 28px #b58bff55'}}><Bot size={54}/></div><small style={{marginTop:12}}>PULSE AI ASSISTANT</small></div><div><div className="pulse-login__bubble">Olá! Sou a assistente do Pulse. Como posso ajudar hoje?</div><div className="pulse-login__bubble pulse-login__bubble--reply">Quero saber mais sobre os serviços.</div><div className="pulse-login__typing">● Preparando resposta...</div></div></>}
    </div>}
   </div>
  </section>
 </div>
 </main>;
}
