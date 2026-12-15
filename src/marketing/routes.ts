import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID, randomBytes, createCipheriv, createDecipheriv, createHash as hash } from 'node:crypto';
import { currentUser, companyScopeOf, type CrmUser } from '../auth.js';
import { isCompanyId } from '../accounts/companies-store.js';
import { validateMarketingCampaign, validateSocialPost } from './contracts.js';

type AssetRecord = {
  id:string; companyId:string; kind:'image'|'video'; originalName:string; mimeType:string;
  sizeBytes:number; checksumSha256:string; createdAt:string; createdBy:string;
};
type PostRecord = ReturnType<typeof validateSocialPost> extends {ok:true;value:infer T}?T:any;
type CampaignRecord = ReturnType<typeof validateMarketingCampaign> extends {ok:true;value:infer T}?T:any;
const MAX_FILE_BYTES=100*1024*1024;
const MIME_EXT:Record<string,string>={'image/jpeg':'.jpg','image/png':'.png','image/webp':'.webp','image/avif':'.avif','video/mp4':'.mp4','video/quicktime':'.mov','video/webm':'.webm'};
const safeName=(name:string)=>path.basename(name).replace(/[\u0000-\u001f\u007f"\\]/g,'_').slice(0,180)||'arquivo';
const iso=(v:unknown)=>typeof v==='string'&&!Number.isNaN(Date.parse(v));
function detectMime(b:Buffer):string|null {
 if(b.length>=3&&b[0]===0xff&&b[1]===0xd8&&b[2]===0xff)return 'image/jpeg';
 if(b.length>=8&&b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return 'image/png';
 if(b.length>=12&&b.toString('ascii',0,4)==='RIFF'&&b.toString('ascii',8,12)==='WEBP')return 'image/webp';
 if(b.length>=12&&b.toString('ascii',4,8)==='ftyp'){const brand=b.toString('ascii',8,12);if(brand==='avif'||brand==='avis')return 'image/avif';return brand.startsWith('3gp')||brand==='qt  '?'video/quicktime':'video/mp4';}
 if(b.length>=4&&b[0]===0x1a&&b[1]===0x45&&b[2]===0xdf&&b[3]===0xa3)return 'video/webm';
 if(b.length>=12&&b.toString('ascii',4,8)==='ftyp'&&b.toString('ascii',8,12)==='avif')return 'image/avif';
 return null;
}
function readJson<T>(file:string,fallback:T):T {
 try { const parsed=JSON.parse(fs.readFileSync(file,'utf8')); return parsed as T; }
 catch(error:any){ if(error?.code==='ENOENT')return fallback; throw new Error('O armazenamento de marketing está ilegível.'); }
}
function writeJson(file:string,value:unknown){
 fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
 const temp=file+'.'+randomUUID()+'.tmp';
 fs.writeFileSync(temp,JSON.stringify(value),{mode:0o600,flag:'wx'});
 fs.renameSync(temp,file);
}
function canManage(user:CrmUser|null):boolean {
 // Até existir o papel de administrador da empresa, apenas o proprietário geral pode
 // operar o módulo. Funcionários nunca recebem acesso por acidente.
 return Boolean(user&&user.role==='admin'&&user.kind!=='user');
}


type Provider='meta'|'tiktok';
type OAuthState={companyId:string;userId:string;provider:Provider;expiresAt:number;verifier?:string};
const oauthStates=new Map<string,OAuthState>();
function encryptionKey():Buffer|null {
 const raw=process.env.CRM_MARKETING_TOKEN_KEY||'';
 try{const key=Buffer.from(raw,'base64');return key.length===32?key:null}catch{return null}
}
function encryptToken(value:string):string {
 const key=encryptionKey();if(!key)throw new Error('CRM_MARKETING_TOKEN_KEY ausente ou inválida.');
 const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv),encrypted=Buffer.concat([cipher.update(value,'utf8'),cipher.final()]);
 return [iv.toString('base64url'),cipher.getAuthTag().toString('base64url'),encrypted.toString('base64url')].join('.');
}
function decryptToken(value:string):string {
 const key=encryptionKey();if(!key)throw new Error('CRM_MARKETING_TOKEN_KEY ausente ou inválida.');
 const [iv,tag,data]=value.split('.');const decipher=createDecipheriv('aes-256-gcm',key,Buffer.from(iv,'base64url'));decipher.setAuthTag(Buffer.from(tag,'base64url'));
 return Buffer.concat([decipher.update(Buffer.from(data,'base64url')),decipher.final()]).toString('utf8');
}
function connectionFile(root:string,companyId:string){return path.join(root,'marketing',companyId,'connections.json')}
function loadConnections(root:string,companyId:string):any[] {return readJson(connectionFile(root,companyId),[])}
function saveConnection(root:string,companyId:string,provider:Provider,data:any){
 const rows=loadConnections(root,companyId).filter(row=>row.provider!==provider);
 rows.push({provider,...data,updatedAt:new Date().toISOString()});writeJson(connectionFile(root,companyId),rows);
}
function safePublicConnections(rows:any[]){
 return rows.map(row=>({provider:row.provider,connected:true,connectedAt:row.connectedAt,accountName:row.accountName||null,accountId:row.accountId||null,instagramAccountId:row.instagramAccountId||null,adAccounts:row.adAccounts||[],scopes:row.scopes||[],expiresAt:row.expiresAt||null}));
}

export function marketingRoutes(dataDir:string, companyIsActive:(id:string)=>boolean){
 const router=express.Router();
 router.use('/api/marketing',(req,res,next)=>{
  res.setHeader('Cache-Control','no-store');
  if(req.path.startsWith('/oauth/'))return next();
  const user=currentUser(req);
  if(!user)return res.status(401).json({error:'Sessão necessária.'});
  if(!canManage(user))return res.status(403).json({error:'A Central de Marketing exige perfil administrador da empresa.'});
  const companyId=companyScopeOf(user);
  if(!isCompanyId(companyId)||!companyIsActive(companyId))return res.status(403).json({error:'Empresa indisponível.'});
  (req as any).marketingCompanyId=companyId;
  (req as any).marketingActorId=user.id;
  next();
 });
 const tenantDir=(req:express.Request)=>path.join(dataDir,'marketing',(req as any).marketingCompanyId);
 const readAssets=(req:express.Request):AssetRecord[]=>readJson(path.join(tenantDir(req),'assets.json'),[]);
 const readPosts=(req:express.Request):any[]=>readJson(path.join(tenantDir(req),'posts.json'),[]);
 const readCampaigns=(req:express.Request):any[]=>readJson(path.join(tenantDir(req),'campaigns.json'),[]);
 router.get('/api/marketing/connections',(req,res)=>{
  try{return res.json({connections:safePublicConnections(loadConnections(dataDir,(req as any).marketingCompanyId))});}
  catch{return res.status(503).json({error:'Não foi possível ler as conexões.'});}
 });
 router.get('/api/marketing/connections/:provider/start',(req,res)=>{
  const provider=req.params.provider as Provider;
  if(provider!=='meta'&&provider!=='tiktok')return res.status(404).json({error:'Provedor não suportado.'});
  if(!encryptionKey())return res.status(503).json({error:'Configure CRM_MARKETING_TOKEN_KEY antes de conectar contas.'});
  const state=randomBytes(32).toString('base64url'),companyId=(req as any).marketingCompanyId as string,userId=(req as any).marketingActorId as string;
  const redirectUri=process.env[provider==='meta'?'META_MARKETING_REDIRECT_URI':'TIKTOK_MARKETING_REDIRECT_URI']||'';
  if(!redirectUri.startsWith('https://'))return res.status(503).json({error:'Configure a URL HTTPS de retorno OAuth para este provedor.'});
  let url:URL;
  if(provider==='meta'){
   const clientId=process.env.META_APP_ID||'';
   if(!clientId)return res.status(503).json({error:'Configure META_APP_ID.'});
   oauthStates.set(state,{companyId,userId,provider,expiresAt:Date.now()+10*60*1000});
   url=new URL('https://www.facebook.com/v27.0/dialog/oauth');
   url.searchParams.set('client_id',clientId);url.searchParams.set('redirect_uri',redirectUri);url.searchParams.set('state',state);
   url.searchParams.set('response_type','code');url.searchParams.set('scope','pages_show_list,pages_read_engagement,pages_manage_posts,instagram_basic,instagram_content_publish,ads_read,ads_management');
  }else{
   const clientKey=process.env.TIKTOK_CLIENT_KEY||'';
   if(!clientKey)return res.status(503).json({error:'Configure TIKTOK_CLIENT_KEY.'});
   const verifier=randomBytes(32).toString('base64url'),challenge=hash('sha256').update(verifier).digest('base64url');
   oauthStates.set(state,{companyId,userId,provider,expiresAt:Date.now()+10*60*1000,verifier});
   url=new URL('https://www.tiktok.com/v2/auth/authorize/');
   url.searchParams.set('client_key',clientKey);url.searchParams.set('redirect_uri',redirectUri);url.searchParams.set('state',state);
   url.searchParams.set('response_type','code');url.searchParams.set('scope','user.info.basic,video.publish,video.upload');
   url.searchParams.set('code_challenge',challenge);url.searchParams.set('code_challenge_method','S256');
  }
  return res.json({authorizationUrl:url.toString()});
 });
 router.get('/api/marketing/oauth/:provider/callback',async(req,res)=>{
  const provider=req.params.provider as Provider,state=String(req.query.state||''),code=String(req.query.code||'');
  const pending=oauthStates.get(state);oauthStates.delete(state);
  const fail=(message:string)=>res.status(400).type('text').send('Não foi possível conectar a conta: '+message+'. Feche esta janela e tente novamente no CRM.');
  if(!pending||pending.provider!==provider||pending.expiresAt<Date.now()||!code)return fail('autorização inválida ou expirada');
  if(!companyIsActive(pending.companyId))return fail('empresa indisponível');
  try{
   const redirectUri=process.env[provider==='meta'?'META_MARKETING_REDIRECT_URI':'TIKTOK_MARKETING_REDIRECT_URI']||'';
   let token:any,accountName:string|null=null,accountId:string|null=null,instagramAccountId:string|null=null,pageAccessToken:string|null=null,adAccounts:any[]=[] ,scopes:string[]=[];
   if(provider==='meta'){
    const clientId=process.env.META_APP_ID||'',clientSecret=process.env.META_APP_SECRET||'';
    if(!clientId||!clientSecret)throw new Error('Credenciais Meta não configuradas');
    const exchange=new URL('https://graph.facebook.com/v27.0/oauth/access_token');
    exchange.searchParams.set('client_id',clientId);exchange.searchParams.set('client_secret',clientSecret);exchange.searchParams.set('redirect_uri',redirectUri);exchange.searchParams.set('code',code);
    const response=await fetch(exchange);token=await response.json() as any;if(!response.ok||!token.access_token)throw new Error('A Meta recusou a troca do código OAuth');
    const longUrl=new URL('https://graph.facebook.com/v27.0/oauth/access_token');
    longUrl.searchParams.set('grant_type','fb_exchange_token');longUrl.searchParams.set('client_id',clientId);longUrl.searchParams.set('client_secret',clientSecret);longUrl.searchParams.set('fb_exchange_token',token.access_token);
    const longResponse=await fetch(longUrl);const longToken=await longResponse.json() as any;if(longResponse.ok&&longToken.access_token)token=longToken;
    const pagesUrl=new URL('https://graph.facebook.com/v27.0/me/accounts');pagesUrl.searchParams.set('fields','id,name,instagram_business_account{id,username}');pagesUrl.searchParams.set('access_token',token.access_token);
    const pagesResponse=await fetch(pagesUrl);const pages=await pagesResponse.json() as any;
    if(pagesResponse.ok&&Array.isArray(pages.data)&&pages.data.length){const selectedPage=pages.data.find((p:any)=>p.instagram_business_account?.id)||pages.data[0];accountName=selectedPage.name||null;accountId=selectedPage.id||null;instagramAccountId=selectedPage.instagram_business_account?.id||null;pageAccessToken=selectedPage.access_token||null;}
    const adsUrl=new URL('https://graph.facebook.com/v27.0/me/adaccounts');adsUrl.searchParams.set('fields','id,name,account_status,currency');adsUrl.searchParams.set('access_token',token.access_token);const adsResponse=await fetch(adsUrl);const ads=await adsResponse.json() as any;if(adsResponse.ok&&Array.isArray(ads.data))adAccounts=ads.data.map((a:any)=>({id:a.id,name:a.name,currency:a.currency,status:a.account_status}));
    scopes=String(token.granted_scopes||'').split(',').filter(Boolean);
   }else{
    const clientKey=process.env.TIKTOK_CLIENT_KEY||'',clientSecret=process.env.TIKTOK_CLIENT_SECRET||'';
    if(!clientKey||!clientSecret||!pending.verifier)throw new Error('Credenciais TikTok não configuradas');
    const response=await fetch('https://open.tiktokapis.com/v2/oauth/token/',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({client_key:clientKey,client_secret:clientSecret,code,grant_type:'authorization_code',redirect_uri:redirectUri,code_verifier:pending.verifier})});
    const body=await response.json() as any;if(!response.ok||body.error?.code!=='ok'||!body.data?.access_token)throw new Error('O TikTok recusou a troca do código OAuth');
    token=body.data;accountId=token.open_id||null;
    const info=await fetch('https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name,username',{headers:{Authorization:'Bearer '+token.access_token}});
    const profile=await info.json() as any;if(info.ok)accountName=profile.data?.user?.display_name||profile.data?.user?.username||null;
    scopes=String(token.scope||'').split(',').filter(Boolean);
   }
   const connectedAt=new Date().toISOString();
   const stored={accessToken:encryptToken(token.access_token),pageAccessToken:pageAccessToken?encryptToken(pageAccessToken):null,refreshToken:token.refresh_token?encryptToken(token.refresh_token):null,tokenType:token.token_type||'bearer',expiresAt:token.expires_in?new Date(Date.now()+Number(token.expires_in)*1000).toISOString():null,accountName,accountId,instagramAccountId,adAccounts,scopes,connectedAt,connectedBy:pending.userId};
   saveConnection(dataDir,pending.companyId,provider,stored);
   return res.status(200).type('text').send('Conta conectada com sucesso. Volte à Central de Marketing e atualize a tela.');
  }catch(error){console.error('[CRM][marketing] Falha no OAuth '+provider+'.');return fail('falha na autorização do provedor');}
 });
 router.delete('/api/marketing/connections/:provider',(req,res)=>{
  const provider=req.params.provider as Provider;if(provider!=='meta'&&provider!=='tiktok')return res.status(404).json({error:'Provedor não suportado.'});
  try{const rows=loadConnections(dataDir,(req as any).marketingCompanyId).filter(row=>row.provider!==provider);writeJson(connectionFile(dataDir,(req as any).marketingCompanyId),rows);return res.json({ok:true});}
  catch{return res.status(500).json({error:'Não foi possível desconectar a conta.'});}
 });

 router.get('/api/marketing/state',(req,res)=>{
  try{return res.json({assets:readAssets(req),posts:readPosts(req),campaigns:readCampaigns(req),storage:'private-local',companyId:(req as any).marketingCompanyId});}
  catch{return res.status(503).json({error:'Não foi possível ler os dados da Central de Marketing.'});}
 });
 router.post('/api/marketing/assets',express.raw({type:Object.keys(MIME_EXT),limit:MAX_FILE_BYTES}), (req,res)=>{
  const body=Buffer.isBuffer(req.body)?req.body:Buffer.alloc(0);
  if(!body.length)return res.status(400).json({error:'Envie o conteúdo binário do arquivo.'});
  if(body.length>MAX_FILE_BYTES)return res.status(413).json({error:'Arquivo acima de 100 MB.'});
  const actual=detectMime(body), declared=String(req.header('content-type')||'').split(';')[0].toLowerCase();
  if(!actual||actual!==declared||!MIME_EXT[actual])return res.status(415).json({error:'Formato não permitido ou assinatura do arquivo incompatível.'});
  const companyId=(req as any).marketingCompanyId as string, actorId=(req as any).marketingActorId as string;
  const id=randomUUID(), checksumSha256=createHash('sha256').update(body).digest('hex'), createdAt=new Date().toISOString();
  const record:AssetRecord={id,companyId,kind:actual.startsWith('image/')?'image':'video',originalName:safeName((()=>{try{return decodeURIComponent(req.header('x-file-name')||'arquivo')}catch{return 'arquivo'}})()),mimeType:actual,sizeBytes:body.length,checksumSha256,createdAt,createdBy:actorId};
  try{
   const dir=tenantDir(req);fs.mkdirSync(dir,{recursive:true,mode:0o700});
   const file=path.join(dir,id+MIME_EXT[actual]);fs.writeFileSync(file,body,{mode:0o600,flag:'wx'});
   const assets=readAssets(req);assets.unshift(record);writeJson(path.join(dir,'assets.json'),assets);
   return res.status(201).json({asset:record});
  }catch{return res.status(500).json({error:'Não foi possível armazenar o arquivo.'});}
 });
 router.get('/api/marketing/assets/:id',(req,res)=>{
  if(!/^[0-9a-f-]{36}$/i.test(req.params.id))return res.status(400).json({error:'Identificador inválido.'});
  const asset=readAssets(req).find(a=>a.id===req.params.id&&(a.companyId===(req as any).marketingCompanyId));
  if(!asset)return res.status(404).json({error:'Arquivo não encontrado.'});
  const ext=MIME_EXT[asset.mimeType];if(!ext)return res.status(404).end();
  const file=path.join(tenantDir(req),asset.id+ext);
  try{
   const bytes=fs.readFileSync(file);
   if(bytes.length!==asset.sizeBytes||createHash('sha256').update(bytes).digest('hex')!==asset.checksumSha256)return res.status(409).json({error:'Arquivo não confere com o índice.'});
   res.setHeader('Content-Type',asset.mimeType);res.setHeader('Content-Length',String(bytes.length));res.setHeader('Content-Disposition',`inline; filename="${safeName(asset.originalName)}"`);res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Cache-Control','private, no-store');return res.end(bytes);
  }catch{return res.status(404).json({error:'Arquivo não encontrado.'});}
 });
 router.delete('/api/marketing/assets/:id',(req,res)=>{
  const dir=tenantDir(req), assets=readAssets(req), asset=assets.find(a=>a.id===req.params.id);
  if(!asset)return res.status(404).json({error:'Arquivo não encontrado.'});
  if(readPosts(req).some(p=>p.assetIds?.includes(asset.id))||readCampaigns(req).some(c=>c.creativeAssetIds?.includes(asset.id)))return res.status(409).json({error:'Este arquivo está sendo usado por uma publicação ou campanha.'});
  try{fs.rmSync(path.join(dir,asset.id+MIME_EXT[asset.mimeType]),{force:true});writeJson(path.join(dir,'assets.json'),assets.filter(a=>a.id!==asset.id));return res.json({ok:true});}
  catch{return res.status(500).json({error:'Não foi possível remover o arquivo.'});}
 });
 router.post('/api/marketing/posts',(req,res)=>{
  const companyId=(req as any).marketingCompanyId as string, actorId=(req as any).marketingActorId as string;
  const input={...req.body,companyId,id:randomUUID(),createdAt:new Date().toISOString(),createdBy:actorId};
  const result=validateSocialPost(input,companyId);
  if(!result.ok)return res.status(400).json({error:result.error});
  const assets=readAssets(req);
  if(result.value.assetIds.some(id=>!assets.some(a=>a.id===id&&a.companyId===companyId)))return res.status(400).json({error:'A publicação contém mídia que não pertence a esta empresa.'});
  try{const rows=readPosts(req);rows.unshift(result.value);writeJson(path.join(tenantDir(req),'posts.json'),rows);return res.status(201).json({post:result.value});}
  catch{return res.status(500).json({error:'Não foi possível salvar a publicação.'});}
 });
 router.post('/api/marketing/campaigns',(req,res)=>{
  const companyId=(req as any).marketingCompanyId as string, actorId=(req as any).marketingActorId as string;
  const input={...req.body,companyId,id:randomUUID(),createdAt:new Date().toISOString(),createdBy:actorId,status:'draft'};
  const result=validateMarketingCampaign(input,companyId);
  if(!result.ok)return res.status(400).json({error:result.error});
  const assets=readAssets(req);
  if(result.value.creativeAssetIds.some(id=>!assets.some(a=>a.id===id&&a.companyId===companyId)))return res.status(400).json({error:'A campanha contém criativo que não pertence a esta empresa.'});
  try{const rows=readCampaigns(req);rows.unshift(result.value);writeJson(path.join(tenantDir(req),'campaigns.json'),rows);return res.status(201).json({campaign:result.value});}
  catch{return res.status(500).json({error:'Não foi possível salvar a campanha.'});}
 });
 return router;
}
