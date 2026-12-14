import { useEffect, useState } from 'react';

// Foto de perfil do WhatsApp do cliente, com as iniciais enquanto carrega ou quando não há foto
// (ou a privacidade do cliente esconde). Cada conversa é buscada uma vez por sessão da tela.
// A imagem vem do próprio CRM (/photo/image): a CSP (img-src 'self') bloqueava a URL do WhatsApp.
const photoCache = new Map<string, Promise<string | null>>();
function photoOf(id: string): Promise<string | null> {
  let pending = photoCache.get(id);
  if (!pending) {
    pending = fetch('/api/conversations/' + encodeURIComponent(id) + '/photo', { credentials: 'same-origin' })
      .then(r => r.ok ? r.json() : { url: null })
      .then(data => (typeof data?.url === 'string' && data.url ? '/api/conversations/' + encodeURIComponent(id) + '/photo/image' : null))
      .catch(() => null);
    photoCache.set(id, pending);
  }
  return pending;
}

const PALETTE = ['#F26B2E', '#3B6BFF', '#16A34A', '#9333EA', '#DB2777', '#0891B2', '#CA8A04', '#4F46E5'];
function initialsOf(name: string) {
  const parts = name.replace(/[^\p{L}\p{N}\s]/gu, ' ').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  const first = parts[0][0] || '';
  const last = parts.length > 1 ? parts[parts.length - 1][0] : '';
  return (first + last).toUpperCase();
}
function colorOf(seed: string) {
  let hash = 0;
  for (const ch of seed) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return PALETTE[hash % PALETTE.length];
}

export function ContactAvatar({ id, name, size = 40, className = '' }: { id?: string; name: string; size?: number; className?: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setUrl(null); setFailed(false);
    if (!id || id.startsWith('preview') || id === 'demo-1') return;
    let alive = true;
    void photoOf(id).then(found => { if (alive) setUrl(found); });
    return () => { alive = false; };
  }, [id]);
  const style = { width: size, height: size, minWidth: size, fontSize: Math.round(size * 0.38), background: colorOf(name || id || '?') };
  return (
    <span className={`avatar contact-avatar pulse-avatar ${className}`} style={style} aria-hidden="true">
      {url && !failed ? <img src={url} alt="" referrerPolicy="no-referrer" onError={() => setFailed(true)}/> : initialsOf(name || '?')}
    </span>
  );
}
