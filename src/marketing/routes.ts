import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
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
const safeName=(name:string)=>path.basename(name).replace(/[\u0000-\u001f\u007f]/g,'_').slice(0,180)||'arquivo';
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
export function marketingRoutes(dataDir:string, companyIsActive:(id:string)=>boolean){
 const router=express.Router();
 router.use('/api/marketing',(req,res,next)=>{
  res.setHeader('Cache-Control','no-store');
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
  const record:AssetRecord={id,companyId,kind:actual.startsWith('image/')?'image':'video',originalName:safeName(decodeURIComponent(req.header('x-file-name')||'arquivo')),mimeType:actual,sizeBytes:body.length,checksumSha256,createdAt,createdBy:actorId};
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
