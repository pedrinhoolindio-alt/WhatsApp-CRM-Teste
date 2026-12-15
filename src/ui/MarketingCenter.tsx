import { useEffect, useMemo, useRef, useState } from 'react';
import { ImagePlus, Video, CalendarDays, Megaphone, LayoutGrid, Upload, Trash2, Plus, Eye, Clock3, CheckCircle2, AlertCircle, Instagram, Facebook, Play, Pause, X, FileImage, BarChart3, Wallet, Target, Sparkles } from 'lucide-react';

type Asset = { id:string; name:string; type:'image'|'video'; url:string; size:number; addedAt:string };
type Post = { id:string; caption:string; channels:string[]; format:string; assets:string[]; date:string; status:'Rascunho'|'Agendado'; };
type Campaign = { id:string; name:string; objective:string; budget:number; duration:number; audience:string; status:'Rascunho'|'Pausada'; };

const STORE='crm.marketing.preview.v1';
const money=(v:number)=>v.toLocaleString('pt-BR',{style:'currency',currency:'BRL'});
const readStore=()=>{try{return JSON.parse(localStorage.getItem(STORE)||'{}')}catch{return {}}};
const initialPosts:Post[]=[{id:'demo-post-1',caption:'Uma novidade especial está chegando! Conheça nossas oportunidades e fale com nossa equipe. 💙',channels:['Instagram','Facebook'],format:'Feed',assets:[],date:'',status:'Rascunho'}];

export function MarketingCenter(){
 const [tab,setTab]=useState<'overview'|'library'|'composer'|'calendar'|'ads'>('overview');
 const [assets,setAssets]=useState<Asset[]>([]);
 const [posts,setPosts]=useState<Post[]>(()=>readStore().posts||initialPosts);
 const [campaigns,setCampaigns]=useState<Campaign[]>(()=>readStore().campaigns||[]);
 const [caption,setCaption]=useState('');
 const [channels,setChannels]=useState<string[]>(['Instagram','Facebook']);
 const [format,setFormat]=useState('Feed');
 const [selected,setSelected]=useState<string[]>([]);
 const [schedule,setSchedule]=useState('');
 const [campaignName,setCampaignName]=useState('');
 const [objective,setObjective]=useState('Leads');
 const [budget,setBudget]=useState('50');
 const [duration,setDuration]=useState('7');
 const [audience,setAudience]=useState('Fortaleza e região metropolitana');
 const [notice,setNotice]=useState('');
 const fileRef=useRef<HTMLInputElement>(null);
 useEffect(()=>{try{localStorage.setItem(STORE,JSON.stringify({posts,campaigns}))}catch{setNotice('Não foi possível salvar os rascunhos neste navegador.')}},[posts,campaigns]);
 const selectedAssets=useMemo(()=>assets.filter(a=>selected.includes(a.id)),[assets,selected]);
 const totalBudget=Number(budget||0)*Number(duration||0);
 function addFiles(files:FileList|null){
  if(!files)return;
  const accepted=Array.from(files).filter(f=>f.type.startsWith('image/')||f.type.startsWith('video/'));
  if(accepted.length!==files.length)setNotice('Alguns arquivos foram ignorados. Envie apenas fotos ou vídeos.');
  const tooLarge=accepted.filter(f=>f.size>20*1024*1024);
  if(tooLarge.length)setNotice('Arquivos acima de 20 MB não foram adicionados nesta demonstração.');
  const ready=accepted.filter(f=>f.size<=20*1024*1024);
  void Promise.all(ready.map(async file=>{const response=await apiFetch('/api/marketing/assets',{method:'POST',headers:{'Content-Type':file.type,'X-File-Name':encodeURIComponent(file.name)},body:file});const data=await response.json();if(!response.ok)throw new Error(data.error||'Falha no upload.');const a=data.asset;return {id:a.id,name:a.originalName,type:a.kind,url:'/api/marketing/assets/'+a.id,size:a.sizeBytes,addedAt:a.createdAt} as Asset})).then(added=>{setAssets(old=>[...added,...old]);setNotice(added.length+' arquivo(s) armazenado(s) no servidor.');}).catch(e=>setNotice(e.message));
 }
 function createPost(){
  if(!caption.trim()){setNotice('Escreva uma legenda antes de salvar.');return}
  if(!channels.length){setNotice('Selecione pelo menos um canal.');return}
  if(!selected.length){setNotice('Adicione pelo menos uma foto ou vídeo.');return}
  if(schedule&&new Date(schedule)<=new Date()){setNotice('Escolha uma data futura para agendar.');return}
  const placements:Record<string,string>={'Feed':'feed','Carrossel':'carousel','Story':'story','Reels / Vídeo curto':'reel'};
  void apiFetch('/api/marketing/posts',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({caption:caption.trim(),channels:channels.map(ch=>ch==='Instagram'?'instagram':ch==='Facebook'?'facebook':'tiktok'),placements:[placements[format]||'feed'],assetIds:selected,...(schedule?{scheduledAt:new Date(schedule).toISOString()}:{})})}).then(async r=>{const data=await r.json();if(!r.ok)throw new Error(data.error||'Falha ao salvar publicação.');const p=data.post;setPosts(old=>[{id:p.id,caption:p.caption,channels,format,assets:p.assetIds,date:p.scheduledAt||'',status:p.status==='scheduled'?'Agendado':'Rascunho'},...old]);setCaption('');setSelected([]);setSchedule('');setTab('calendar');setNotice('Publicação salva no servidor. Ainda não foi enviada às redes.');}).catch(e=>setNotice(e.message));
 }
 function createCampaign(){
  if(!campaignName.trim()){setNotice('Informe o nome da campanha.');return}
  if(!Number.isFinite(Number(budget))||Number(budget)<1){setNotice('O orçamento diário mínimo nesta simulação é R$ 1,00.');return}
  if(!selected.length){setNotice('Selecione ao menos um criativo na aba Criar publicação antes de planejar a campanha.');return}
  const objectives:Record<string,string>={'Reconhecimento':'awareness','Tráfego':'traffic','Engajamento':'engagement','Leads':'leads','Vendas':'sales','Promoção de aplicativo':'app_promotion'};
  void apiFetch('/api/marketing/campaigns',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:campaignName.trim(),platforms:platforms.map(x=>x==='Meta'?'meta':'tiktok'),objective:objectives[objective]||'leads',budget:{type:'daily',amountMinor:Math.round(Number(budget)*100),currency:'BRL'},startsAt:new Date(Date.now()+60000).toISOString(),endsAt:new Date(Date.now()+(Number(duration)||1)*86400000).toISOString(),creativeAssetIds:selected,targeting:{countries:['BR'],regions:[audience],minimumAge:18,maximumAge:65}})}).then(async r=>{const data=await r.json();if(!r.ok)throw new Error(data.error||'Falha ao salvar campanha.');const c=data.campaign;setCampaigns(old=>[{id:c.id,name:c.name,objective,budget:Number(budget),duration:Number(duration),audience,status:'Rascunho'},...old]);setCampaignName('');setTab('ads');setNotice('Campanha salva no servidor como rascunho. Nenhum anúncio foi ativado.');}).catch(e=>setNotice(e.message));
 }
 const tabs=[['overview','Visão geral'],['library','Biblioteca'],['composer','Criar publicação'],['calendar','Calendário'],['ads','Anúncios']] as const;
 return <section className="marketing-center">
  <div className="marketing-hero"><div><div className="marketing-eyebrow"><Sparkles size={14}/> CENTRAL DE MARKETING</div><h2>Seu conteúdo. Suas campanhas. Em um só lugar.</h2><p>Planeje publicações e organize anúncios para Instagram, Facebook e TikTok.</p></div><div className="marketing-hero-mark"><Megaphone size={34}/></div></div>
  <div className="marketing-tabs" role="tablist">{tabs.map(([id,label])=><button key={id} type="button" role="tab" aria-selected={tab===id} className={tab===id?'active':''} onClick={()=>setTab(id)}>{label}</button>)}</div>
  {loading&&<div className="marketing-notice">Carregando dados salvos da empresa...</div>}
  {notice&&<div className="marketing-notice"><AlertCircle size={16}/><span>{notice}</span><button type="button" onClick={()=>setNotice('')} aria-label="Fechar aviso"><X size={15}/></button></div>}
  <div className="marketing-demo-note"><AlertCircle size={16}/><span><b>Modo de demonstração:</b> arquivos, rascunhos e campanhas ficam neste navegador. As contas sociais ainda não estão conectadas e nada é publicado ou cobrado.</span></div>
  {tab==='overview'&&<div className="marketing-content">
   <div className="marketing-kpis"><div><span>Arquivos na biblioteca</span><b>{assets.length}</b><small>Fotos e vídeos nesta sessão</small></div><div><span>Publicações planejadas</span><b>{posts.length}</b><small>Rascunhos e agendamentos</small></div><div><span>Campanhas criadas</span><b>{campaigns.length}</b><small>Todas em rascunho</small></div><div><span>Investimento ativo</span><b>{money(0)}</b><small>Nenhuma campanha ativa</small></div></div>
   <div className="marketing-shortcuts"><button onClick={()=>setTab('library')}><ImagePlus/><b>Adicionar fotos e vídeos</b><span>Monte sua biblioteca de conteúdo</span></button><button onClick={()=>setTab('composer')}><Plus/><b>Criar publicação</b><span>Prepare feed, carrossel, Stories e Reels</span></button><button onClick={()=>setTab('ads')}><Megaphone/><b>Planejar anúncio</b><span>Defina objetivo, orçamento e público</span></button></div>
   <div className="marketing-panel"><div className="marketing-panel-head"><div><h3>Publicações recentes</h3><p>Conteúdos preparados no CRM</p></div><button onClick={()=>setTab('calendar')}>Ver calendário</button></div>{posts.length===0?<p className="marketing-empty">Nenhuma publicação criada ainda.</p>:posts.slice(0,4).map(p=><div className="marketing-list-row" key={p.id}><div className="marketing-list-icon"><ImagePlus/></div><div className="marketing-list-main"><b>{p.caption.slice(0,70)}</b><small>{p.channels.join(' · ')} · {p.format}</small></div><span className="marketing-status">{p.status}</span></div>)}</div>
  </div>}
  {tab==='library'&&<div className="marketing-content">
   <div className="marketing-panel marketing-upload"><div className="marketing-upload-icon"><Upload/></div><h3>Sua biblioteca de mídia</h3><p>Adicione fotos e vídeos para usar nas publicações e nos anúncios.</p><input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp,image/avif,video/mp4,video/quicktime,video/webm" multiple hidden onChange={e=>addFiles(e.target.files)}/><button className="marketing-primary" onClick={()=>fileRef.current?.click()}><Upload size={16}/> Selecionar arquivos</button><small>Protótipo: até 20 MB por arquivo. Fotos e vídeos.</small></div>
   <div className="marketing-panel-head"><div><h3>Arquivos adicionados</h3><p>{assets.length} item(ns)</p></div></div>
   {assets.length===0?<div className="marketing-empty">Sua biblioteca está vazia. Envie a primeira foto ou vídeo.</div>:<div className="marketing-assets">{assets.map(a=><div className="marketing-asset" key={a.id}><div className="marketing-asset-preview">{a.type==='image'?<img src={a.url} alt={a.name}/>:<video src={a.url} muted/>}{a.type==='video'&&<span className="marketing-video-tag"><Play size={12}/></span>}</div><div className="marketing-asset-info"><b title={a.name}>{a.name}</b><small>{(a.size/1024/1024).toFixed(1)} MB · {a.type==='image'?'Imagem':'Vídeo'}</small></div><button title="Remover arquivo" onClick={()=>{void apiFetch('/api/marketing/assets/'+a.id,{method:'DELETE'}).then(async r=>{const d=await r.json();if(!r.ok)throw new Error(d.error||'Não foi possível excluir.');setAssets(old=>old.filter(x=>x.id!==a.id));setSelected(old=>old.filter(x=>x!==a.id));}).catch(e=>setNotice(e.message));}}><Trash2 size={15}/></button></div>)}</div>}
  </div>}
  {tab==='composer'&&<div className="marketing-content marketing-composer">
   <div className="marketing-panel"><div className="marketing-panel-head"><div><h3>Nova publicação</h3><p>Crie um conteúdo e prepare os canais de destino.</p></div><span className="marketing-status">Rascunho</span></div>
    <label className="marketing-field-label">Canais de publicação</label><div className="marketing-channel-picks">{['Instagram','Facebook','TikTok'].map(ch=><button type="button" className={channels.includes(ch)?'picked':''} onClick={()=>setChannels(old=>old.includes(ch)?old.filter(x=>x!==ch):[...old,ch])} key={ch}>{ch==='Instagram'?<Instagram size={17}/>:ch==='Facebook'?<Facebook size={17}/>:<Play size={17}/>} {ch}</button>)}</div>
    <label className="marketing-field-label" htmlFor="marketing-format">Formato</label><select id="marketing-format" value={format} onChange={e=>setFormat(e.target.value)}>{['Feed','Carrossel','Story','Reels / Vídeo curto'].map(x=><option key={x}>{x}</option>)}</select>
    <label className="marketing-field-label" htmlFor="marketing-caption">Legenda / texto</label><textarea id="marketing-caption" rows={5} maxLength={2200} placeholder="Escreva o texto da publicação, oferta, chamada para ação e hashtags..." value={caption} onChange={e=>setCaption(e.target.value)}/><small className="marketing-counter">{caption.length}/2.200 caracteres</small>
    <div className="marketing-panel-head"><div><h3>Mídia da publicação</h3><p>Selecione os arquivos que deseja utilizar.</p></div><button onClick={()=>setTab('library')}><Plus size={15}/> Biblioteca</button></div>
    {assets.length===0?<div className="marketing-empty">Adicione fotos ou vídeos na Biblioteca primeiro.</div>:<div className="marketing-select-assets">{assets.map(a=><button type="button" className={selected.includes(a.id)?'chosen':''} key={a.id} onClick={()=>setSelected(old=>old.includes(a.id)?old.filter(x=>x!==a.id):[...old,a.id])}><span>{a.type==='image'?<FileImage/>:<Video/>}</span><b>{a.name}</b>{selected.includes(a.id)&&<CheckCircle2/>}</button>)}</div>}
    {schedule&&<div className="marketing-schedule-hint"><Clock3 size={15}/> Publicação preparada para {new Date(schedule).toLocaleString('pt-BR')}</div>}
    <label className="marketing-field-label" htmlFor="marketing-schedule">Agendar (opcional)</label><input id="marketing-schedule" type="datetime-local" value={schedule} onChange={e=>setSchedule(e.target.value)}/>
    <div className="marketing-actions"><button className="marketing-primary" onClick={createPost}>Salvar publicação</button><button onClick={()=>{setCaption('');setSelected([]);setSchedule('')}}>Limpar</button></div>
   </div>
   <div className="marketing-panel marketing-live-preview"><div className="marketing-panel-head"><div><h3>Prévia do conteúdo</h3><p>Visualização aproximada</p></div><Eye size={18}/></div><div className="marketing-social-preview"><div className="marketing-social-head"><div className="marketing-avatar">M</div><div><b>Sua empresa</b><small>{channels.join(' · ')||'Selecione um canal'}</small></div></div><div className="marketing-social-media">{selectedAssets[0]?selectedAssets[0].type==='image'?<img src={selectedAssets[0].url} alt="Prévia da publicação"/>:<video src={selectedAssets[0].url} controls/>:<div><ImagePlus size={34}/><span>Sua imagem ou vídeo aparecerá aqui</span></div>}</div><div className="marketing-social-caption"><b>Sua empresa</b> {caption||'A legenda da sua publicação aparecerá aqui.'}</div></div></div>
  </div>}
  {tab==='calendar'&&<div className="marketing-content"><div className="marketing-panel-head"><div><h3>Calendário editorial</h3><p>Organize o conteúdo preparado para os canais.</p></div><button className="marketing-primary" onClick={()=>setTab('composer')}><Plus size={16}/> Nova publicação</button></div>{posts.length===0?<div className="marketing-empty">Seu calendário ainda não tem publicações.</div>:<div className="marketing-panel">{posts.map(p=><div className="marketing-list-row" key={p.id}><div className="marketing-list-icon"><CalendarDays/></div><div className="marketing-list-main"><b>{p.caption.slice(0,90)}</b><small>{p.channels.join(' · ')} · {p.format} · {p.date?new Date(p.date).toLocaleString('pt-BR'):'Sem data definida'}</small></div><span className="marketing-status">{p.status}</span><button title="Excluir rascunho" onClick={()=>setPosts(old=>old.filter(x=>x.id!==p.id))}><Trash2 size={15}/></button></div>)}</div>}</div>}
  {tab==='ads'&&<div className="marketing-content marketing-composer"><div className="marketing-panel"><div className="marketing-panel-head"><div><h3>Planejador de campanhas</h3><p>Configure os parâmetros antes de enviar para a plataforma.</p></div><span className="marketing-status">Sem publicação</span></div>
   <label className="marketing-field-label">Plataformas de anúncios</label><div className="marketing-channel-picks">{['Meta','TikTok'].map(x=><button type="button" className={platforms.includes(x)?'picked':''} onClick={()=>setPlatforms(old=>old.includes(x)?old.filter(y=>y!==x):[...old,x])} key={x}>{x}</button>)}</div>
   <label className="marketing-field-label" htmlFor="campaign-name">Nome da campanha</label><input id="campaign-name" value={campaignName} onChange={e=>setCampaignName(e.target.value)} placeholder="Ex.: Matrículas janeiro 2027"/>
   <label className="marketing-field-label" htmlFor="campaign-objective">Objetivo</label><select id="campaign-objective" value={objective} onChange={e=>setObjective(e.target.value)}>{['Reconhecimento','Tráfego','Engajamento','Leads','Vendas','Promoção de aplicativo'].map(x=><option key={x}>{x}</option>)}</select>
   <label className="marketing-field-label" htmlFor="campaign-audience">Público / região</label><input id="campaign-audience" value={audience} onChange={e=>setAudience(e.target.value)} placeholder="Cidade, estado ou região"/>
   <div className="marketing-two-fields"><div><label className="marketing-field-label" htmlFor="campaign-budget">Orçamento diário (R$)</label><input id="campaign-budget" type="number" min="1" step="1" value={budget} onChange={e=>setBudget(e.target.value)}/></div><div><label className="marketing-field-label" htmlFor="campaign-duration">Duração (dias)</label><input id="campaign-duration" type="number" min="1" max="365" value={duration} onChange={e=>setDuration(e.target.value)}/></div></div>
   <div className="marketing-budget-estimate"><Wallet/><div><small>Investimento estimado</small><b>{money(totalBudget)}</b><small>{money(Number(budget)||0)} por dia × {Number(duration)||0} dias</small></div></div>
   <div className="marketing-demo-note"><AlertCircle size={16}/><span>Estimativa de planejamento. Nenhum valor será cobrado. O criativo, a conta de anúncios e as configurações finais serão revisados antes da integração.</span></div>
   <button className="marketing-primary" onClick={createCampaign}>Salvar campanha como rascunho</button>
  </div><div className="marketing-panel"><div className="marketing-panel-head"><div><h3>Campanhas planejadas</h3><p>Rascunhos locais</p></div><BarChart3/></div>{campaigns.length===0?<div className="marketing-empty">Nenhuma campanha criada.</div>:campaigns.map(c=><div className="marketing-campaign-card" key={c.id}><div><b>{c.name}</b><span className="marketing-status">{c.status}</span></div><small>{c.objective} · {c.audience}</small><strong>{money(c.budget*c.duration)} <small>estimados</small></strong><small>{money(c.budget)}/dia por {c.duration} dias</small><button onClick={()=>setCampaigns(old=>old.filter(x=>x.id!==c.id))}><Trash2 size={14}/> Remover rascunho</button></div>)}</div></div>}
 </section>
}