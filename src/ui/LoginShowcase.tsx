import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { gsap } from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { CalendarDays, ChartNoAxesColumn, ChevronLeft, ChevronRight, Filter, MousePointerClick, Users, X, Zap } from 'lucide-react';

gsap.registerPlugin(ScrollTrigger);

/*
 * Lado esquerdo da tela de login do PULSE CRM (apresentação do produto).
 *
 * - Estado inicial = a composição do layout aprovado: logo, dashboard em perspectiva, ícones flutuantes,
 *   título, texto e três chips.
 * - CLIQUE em qualquer ícone, chip ou no dashboard abre um destaque animado sobre aquele recurso.
 * - ROLAGEM (desktop, sem movimento reduzido): uma timeline do GSAP presa ao scroll (ScrollTrigger + scrub)
 *   movimenta a composição; rolar para cima volta tudo ao estado anterior.
 * - O painel de login fica fora deste componente e nunca é animado.
 */

export type FeatureId = 'whatsapp' | 'reports' | 'team' | 'agenda' | 'realtime' | 'leads' | 'sla' | 'overview';
type Visual = 'chat' | 'heat' | 'queue' | 'calendar' | 'pulse' | 'funnel' | 'ring' | 'kpis';

type Feature = { id: FeatureId; kicker: string; title: string; text: string; points: string[]; visual: Visual };

// Só recursos que o CRM realmente tem.
const FEATURES: Feature[] = [
  { id: 'overview', kicker: 'Visão geral', title: 'Toda a operação em uma tela.', visual: 'kpis',
    text: 'Conversas, fila, oportunidades e tempos de atendimento lado a lado, atualizados ao vivo.',
    points: ['Caixa de entrada com a fila de leads', 'Indicadores do dia sempre à vista', 'Tudo registrado na auditoria'] },
  { id: 'whatsapp', kicker: 'WhatsApp integrado', title: 'O WhatsApp da equipe dentro do CRM.', visual: 'chat',
    text: 'As mensagens do número da empresa chegam na hora, com histórico, fotos, áudios e arquivos.',
    points: ['Mensagem de boas-vindas pelo nome do cliente', 'Envio de arquivos e mídias', 'Histórico completo por cliente'] },
  { id: 'reports', kicker: 'Relatórios', title: 'Veja quando seus clientes mais chamam.', visual: 'heat',
    text: 'O mapa de calor mostra os horários de pico e o painel comercial acompanha o resultado da equipe.',
    points: ['Mapa de calor por dia e hora', 'Painel comercial por atendente', 'Números do dia em tempo real'] },
  { id: 'team', kicker: 'Equipe e fila', title: 'Cada lead com o atendente certo.', visual: 'queue',
    text: 'Os novos contatos entram na fila e o atendente pega o próximo com um clique. Ninguém responde duas vezes.',
    points: ['Fila de novos leads', 'Permissões por usuário', 'Transferência entre atendentes'] },
  { id: 'agenda', kicker: 'Atividades', title: 'Nenhum retorno esquecido.', visual: 'calendar',
    text: 'Tarefas e follow-ups ficam ligados ao cliente, com data, responsável e aviso de atraso.',
    points: ['Tarefas por cliente', 'Follow-up de quem parou de responder', 'Lista do dia por atendente'] },
  { id: 'realtime', kicker: 'Atendimento em tempo real', title: 'O relógio corre desde a primeira mensagem.', visual: 'pulse',
    text: 'O CRM mede o tempo até a primeira resposta humana, a duração do atendimento e a espera pelo cliente.',
    points: ['Tempo da 1ª resposta', 'Tempo de atendimento', 'Espera pelo cliente com aviso'] },
  { id: 'leads', kicker: 'Gestão de leads e vendas', title: 'Da conversa ao negócio fechado.', visual: 'funnel',
    text: 'O funil de oportunidades e o quadro de atendimentos mostram em que etapa cada cliente está.',
    points: ['Funil de oportunidades', 'Quadro por etapa (kanban)', 'Copiloto de IA sugere respostas'] },
  { id: 'sla', kicker: 'Painel do supervisor', title: 'O alerta chega antes do prazo estourar.', visual: 'ring',
    text: 'O supervisor vê todos os atendimentos com o tempo de cada um e recebe aviso de atenção e de estouro.',
    points: ['Limites de atenção e estouro', 'Horário de atendimento configurável', 'Painel com toda a equipe'] },
];
const byId = (id: FeatureId) => FEATURES.find(f => f.id === id)!;

function WhatsAppGlyph({ size = 30 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <path d="M16 3.2A12.7 12.7 0 0 0 5.1 22.4L3.4 28.6l6.4-1.7A12.7 12.7 0 1 0 16 3.2Z" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinejoin="round"/>
      <path d="M11.6 9.6c.4-.1.8 0 1 .4l1.2 2.7c.2.4.1.8-.2 1.1l-.9.9c.9 1.8 2.3 3.2 4.1 4.1l.9-.9c.3-.3.7-.4 1.1-.2l2.7 1.2c.4.2.5.6.4 1-.4 1.6-1.8 2.5-3.4 2.2-4.2-.8-7.6-4.2-8.4-8.4-.3-1.6.6-3 2.2-3.4Z" fill="currentColor"/>
    </svg>
  );
}

/** Logo nova (marca P + PULSE CRM + GESTÃO DE ATENDIMENTOS), desenhada em vetor: nítida em qualquer tela. */
export function PulseLogo({ className = '' }: { className?: string }) {
  // ids únicos: com dois logos na página (um escondido), um gradiente compartilhado deixaria a marca invisível.
  const uid = useId().replace(/:/g, '');
  return (
    <div className={`pl-logo ${className}`} role="img" aria-label="PULSE CRM, gestão de atendimentos">
      <svg className="pl-logo-mark" viewBox="0 0 120 132" aria-hidden="true">
        <defs>
          <linearGradient id={`${uid}w`} x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#FFFFFF"/><stop offset="1" stopColor="#C9CED6"/></linearGradient>
          <linearGradient id={`${uid}o`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#FFA14A"/><stop offset="1" stopColor="#E8590C"/></linearGradient>
        </defs>
        <path d="M30 6H78a38 38 0 0 1 0 76H50l7-22H77a16 16 0 0 0 0-32H38Z" fill={`url(#${uid}w)`}/>
        <path d="M36 60h30L44 126H12Z" fill={`url(#${uid}o)`}/>
      </svg>
      <span className="pl-logo-rule" aria-hidden="true"/>
      <span className="pl-logo-text" aria-hidden="true">
        <b><span>PULSE</span> <em>CRM</em></b>
        <small>GESTÃO DE ATENDIMENTOS</small>
      </span>
    </div>
  );
}

/* ----------------------------- Visuais animados de cada recurso ----------------------------- */
function FeatureVisual({ visual }: { visual: Visual }) {
  switch (visual) {
    case 'chat': return (
      <div className="pv pv-chat">
        <div className="pv-msg in" data-a>Olá! Quero saber o valor do curso 👋</div>
        <div className="pv-msg out" data-a>Bem-vinda, Ana! Já te passo todos os detalhes.</div>
        <div className="pv-msg in" data-a>Perfeito, aguardo 🙂</div>
        <div className="pv-typing" data-a><i/><i/><i/></div>
      </div>
    );
    case 'heat': return (
      <div className="pv pv-heat">
        {Array.from({ length: 42 }, (_, i) => {
          const level = [1, 2, 3, 4, 3, 2, 1][i % 7] * ([1, 2, 3, 3, 2, 1][Math.floor(i / 7)] || 1);
          return <span key={i} className="pv-cell" style={{ ['--h' as string]: Math.min(1, level / 12) }}/>;
        })}
        <small className="pv-cap"><b data-count="14" data-suffix="h">14h</b> é o horário de pico</small>
      </div>
    );
    case 'queue': return (
      <div className="pv pv-queue">
        <div className="pv-col"><small>Fila</small>{[0, 1, 2, 3].map(i => <span key={i} className="pv-lead" data-lead={i}/>)}</div>
        <div className="pv-col pv-agents"><small>Atendentes</small>{['Bia', 'Caio', 'Duda'].map(n => <span key={n} className="pv-agent"><i/>{n}</span>)}</div>
      </div>
    );
    case 'calendar': return (
      <div className="pv pv-cal">
        {Array.from({ length: 28 }, (_, i) => <span key={i} className={`pv-day${[3, 8, 12, 17, 22, 25].includes(i) ? ' on' : ''}`}>{i + 1}</span>)}
        <div className="pv-task" data-a><svg viewBox="0 0 24 24" aria-hidden="true"><path className="pv-check" d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"/></svg>Retornar para Ana · hoje 15h</div>
      </div>
    );
    case 'pulse': return (
      <div className="pv pv-pulse">
        <svg viewBox="0 0 400 120" aria-hidden="true"><path className="pv-ecg" d="M0 70 H120 l18 -40 l22 80 l22 -100 l22 90 l14 -30 H400" fill="none" stroke="#FF8A3D" strokeWidth="4" strokeLinejoin="round" strokeLinecap="round"/></svg>
        <div className="pv-timer"><small>1ª resposta</small><b data-count="47" data-format="mmss">00:47</b><span className="pv-ok">✓ dentro do prazo</span></div>
      </div>
    );
    case 'funnel': return (
      <div className="pv pv-funnel">
        {[['Novo lead', 100], ['Em conversa', 78], ['Proposta', 52], ['Fechado', 31]].map(([label, w]) => (
          <div key={label as string} className="pv-stage"><span className="pv-stage-bar" style={{ width: `${w}%` }}><b>{label}</b><em data-count={w as number} data-suffix="%">{w}%</em></span></div>
        ))}
      </div>
    );
    case 'ring': return (
      <div className="pv pv-ring">
        <svg viewBox="0 0 120 120" aria-hidden="true"><circle cx="60" cy="60" r="50" fill="none" stroke="rgba(255,255,255,.12)" strokeWidth="12"/><circle className="pv-arc" cx="60" cy="60" r="50" fill="none" stroke="#FF8A3D" strokeWidth="12" strokeLinecap="round" transform="rotate(-90 60 60)" pathLength={100} strokeDasharray="100" strokeDashoffset="8"/></svg>
        <div className="pv-ring-label"><b data-count="92" data-suffix="%">92%</b><small>no prazo hoje</small></div>
        <span className="pv-alert" data-a>! 2 atendimentos em atenção</span>
      </div>
    );
    case 'kpis': return (
      <div className="pv pv-kpis">
        <div className="pv-kpi" data-a><small>Conversas hoje</small><b data-count="128">128</b></div>
        <div className="pv-kpi" data-a><small>Na fila</small><b data-count="6">6</b></div>
        <div className="pv-kpi" data-a><small>Negócios fechados</small><b data-count="23">23</b></div>
        <div className="pv-bars">{[40, 62, 50, 84, 70, 96, 78].map((h, i) => <span key={i} style={{ height: `${h}%` }}/>)}</div>
      </div>
    );
  }
}

function playVisual(tl: gsap.core.Timeline, scope: HTMLElement, visual: Visual, at: number) {
  const q = gsap.utils.selector(scope);
  const counters = q('[data-count]') as HTMLElement[];
  counters.forEach(el => {
    const target = Number(el.dataset.count); const suffix = el.dataset.suffix || ''; const mmss = el.dataset.format === 'mmss';
    const o = { v: 0 };
    const show = (v: number) => { el.textContent = mmss ? `00:${String(v).padStart(2, '0')}` : `${v}${suffix}`; };
    show(0); // o JSX traz o valor final (movimento reduzido); a animação conta a partir do zero.
    tl.to(o, { v: target, duration: 1.4, ease: 'power2.out', onUpdate: () => {
      show(Math.round(o.v));
    } }, at + 0.2);
  });
  switch (visual) {
    case 'chat':
      tl.from(q('[data-a]'), { y: 26, scale: 0.85, autoAlpha: 0, stagger: 0.38, duration: 0.5, ease: 'back.out(2)' }, at)
        .to(q('.pv-typing i'), { y: -6, stagger: { each: 0.12, repeat: 3, yoyo: true }, duration: 0.25, ease: 'sine.inOut' }, at + 1.3);
      break;
    case 'heat':
      tl.from(q('.pv-cell'), { scale: 0, autoAlpha: 0, duration: 0.45, ease: 'back.out(2)', stagger: { each: 0.018, grid: [6, 7], from: 'center' } }, at)
        .from(q('.pv-cap'), { y: 14, autoAlpha: 0, duration: 0.4 }, at + 0.6);
      break;
    case 'queue': {
      const leads = q('.pv-lead') as HTMLElement[]; const agents = q('.pv-agent i') as HTMLElement[];
      tl.from(q('.pv-col'), { y: 20, autoAlpha: 0, stagger: 0.15, duration: 0.4 }, at)
        .from(leads, { x: -40, autoAlpha: 0, stagger: 0.12, duration: 0.35, ease: 'back.out(2)' }, at + 0.2);
      leads.slice(0, 3).forEach((lead, i) => {
        const a = agents[i]; if (!a) return;
        const lr = lead.getBoundingClientRect(); const ar = a.getBoundingClientRect();
        tl.to(lead, { x: ar.left - lr.left, y: ar.top - lr.top + (ar.height - lr.height) / 2, scale: 0.8, duration: 0.6, ease: 'power3.inOut' }, at + 0.9 + i * 0.35)
          .to(a, { scale: 1.6, backgroundColor: '#4ADE9B', duration: 0.2, yoyo: true, repeat: 1 }, at + 1.4 + i * 0.35);
      });
      break;
    }
    case 'calendar':
      tl.from(q('.pv-day'), { autoAlpha: 0, y: 8, stagger: 0.015, duration: 0.3 }, at)
        .from(q('.pv-day.on'), { backgroundColor: 'rgba(255,255,255,.04)', color: '#C5CEDC', stagger: 0.12, duration: 0.3 }, at + 0.5)
        .from(q('.pv-task'), { y: 20, autoAlpha: 0, duration: 0.45, ease: 'back.out(1.8)' }, at + 1.1)
        .fromTo(q('.pv-check'), { strokeDasharray: 24, strokeDashoffset: 24 }, { strokeDashoffset: 0, duration: 0.4 }, at + 1.45);
      break;
    case 'pulse': {
      const path = q('.pv-ecg')[0] as unknown as SVGPathElement; const len = path.getTotalLength();
      tl.fromTo(path, { strokeDasharray: len, strokeDashoffset: len }, { strokeDashoffset: 0, duration: 1.4, ease: 'power1.inOut' }, at)
        .from(q('.pv-timer'), { y: 18, autoAlpha: 0, duration: 0.4 }, at + 0.2)
        .from(q('.pv-ok'), { scale: 0.6, autoAlpha: 0, duration: 0.35, ease: 'back.out(2)' }, at + 1.6);
      break;
    }
    case 'funnel':
      tl.from(q('.pv-stage-bar'), { scaleX: 0, transformOrigin: '0 50%', stagger: 0.18, duration: 0.6, ease: 'power3.out' }, at);
      break;
    case 'ring':
      tl.fromTo(q('.pv-arc'), { strokeDashoffset: 100 }, { strokeDashoffset: 8, duration: 1.4, ease: 'power2.out' }, at + 0.2)
        .from(q('.pv-alert'), { y: 16, scale: 0.8, autoAlpha: 0, duration: 0.4, ease: 'back.out(2)' }, at + 1.5);
      break;
    case 'kpis':
      tl.from(q('[data-a]'), { y: 24, autoAlpha: 0, stagger: 0.12, duration: 0.45, ease: 'back.out(1.8)' }, at)
        .from(q('.pv-bars span'), { scaleY: 0, transformOrigin: '50% 100%', stagger: 0.07, duration: 0.5, ease: 'power3.out' }, at + 0.3);
      break;
  }
}

// Partículas de luz subindo ao fundo: [posição %, atraso s, duração s, escala].
const PARTICLES: Array<[number, number, number, number]> = [
  [6, 0, 14, 1], [14, 5, 18, .7], [22, 2, 12, 1.2], [31, 8, 16, .8], [39, 3, 20, 1], [47, 11, 15, .6], [55, 1, 17, 1.1],
  [63, 7, 13, .9], [71, 4, 19, .7], [79, 9, 14, 1.2], [86, 2, 16, .8], [93, 6, 18, 1],
];
// Notificações que aparecem ao lado do dashboard, uma de cada vez (o que o CRM realmente faz).
const TOASTS = [
  { icon: <WhatsAppGlyph size={16}/>, tone: 'wa', title: 'Nova mensagem', text: 'Ana Souza · agora' },
  { icon: '✓', tone: 'ok', title: 'Negócio fechado', text: 'Bruno Lima · R$ 2.400' },
  { icon: '⏱', tone: 'sla', title: '1ª resposta em 38s', text: 'Dentro do prazo' },
  { icon: '🔥', tone: 'hot', title: 'Lead quente', text: 'Carla Dias · proposta' },
];

const reducedMotion = () => typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export function LoginShowcase() {
  const root = useRef<HTMLElement>(null);
  const spotRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const originRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const [active, setActive] = useState<FeatureId | null>(null);
  const closingRef = useRef(false);

  /* ---------- Rolagem: timeline presa ao scroll (só desktop e sem movimento reduzido) ---------- */
  useLayoutEffect(() => {
    const el = root.current; const track = document.querySelector<HTMLElement>('.pl-scroll-track');
    if (!el || !track) return;
    const mm = gsap.matchMedia(); const q = gsap.utils.selector(el);
    mm.add('(prefers-reduced-motion: no-preference) and (min-width: 901px)', () => {
      // a perspectiva inicial (igual ao CSS) passa para o GSAP, que passa a controlar o transform.
      gsap.set(q('.pl-dash'), { transformPerspective: 1400, rotationY: 16, rotationX: 8, rotation: -4 });
      const tl = gsap.timeline({
        defaults: { ease: 'power2.inOut', duration: 1 },
        scrollTrigger: { trigger: track, start: 'top top', end: 'bottom bottom', scrub: 0.7, invalidateOnRefresh: true },
      });
      // 0 → 10. Estado 0 = composição original; rolar para cima desfaz tudo.
      tl.to(q('.pl-hint'), { autoAlpha: 0, y: 10, duration: 0.8, ease: 'none' }, 0)
        .to(q('.pl-progress-fill'), { scaleX: 1, duration: 10, ease: 'none' }, 0)
        .to(q('.pl-ring'), { rotation: 150, duration: 10, ease: 'none' }, 0)
        .to(document.querySelectorAll('.pl-dots'), { backgroundPosition: '0px -60px', duration: 10, ease: 'none' }, 0)
        // 1: o dashboard gira para encarar o usuário e cresce
        .to(q('.pl-dash'), { rotationY: 0, rotationX: 0, rotation: 0, scale: 1.1, x: 30, duration: 2.4 }, 0.4)
        .to(q('.pl-glow'), { opacity: 1, scale: 1.25, duration: 2.4 }, 0.4)
        .to(q('.pl-title'), { y: 10, duration: 2.4 }, 0.4)
        // 2: os ícones abrem em leque, um de cada vez
        .to(q('.pl-tile'), { x: (i: number) => [36, 58, 62, 44][i], y: (i: number) => [-18, -6, 6, 18][i], rotation: (i: number) => [-6, -2, 2, 6][i], stagger: 0.25, duration: 1.4 }, 2.4)
        .to(q('.pl-tile'), { scale: 1.14, stagger: 0.5, duration: 0.5, ease: 'power1.inOut' }, 3)
        .to(q('.pl-tile'), { scale: 1, stagger: 0.5, duration: 0.5, ease: 'power1.inOut' }, 3.5)
        // 3: o dashboard mostra os números (barras e destaque da conversa)
        .to(q('.pl-dash-bars i'), { scaleY: (i: number) => [1.3, 1.1, 1.45, 1.2, 1.35][i], stagger: 0.08, duration: 0.8, transformOrigin: '50% 100%' }, 4.6)
        .to(q('.pl-dash-donut'), { rotation: 200, duration: 1.6 }, 4.6)
        .to(q('.pl-dash-row.hot'), { x: 10, duration: 0.8 }, 4.8)
        // 4: os chips ganham destaque em sequência
        .to(q('.pl-chip'), { y: -8, borderColor: 'rgba(255,138,61,.85)', boxShadow: '0 10px 30px rgba(242,107,46,.28)', stagger: 0.5, duration: 0.6 }, 6)
        .to(q('.pl-chip'), { y: 0, borderColor: 'rgba(255,255,255,.14)', boxShadow: '0 0 0 rgba(0,0,0,0)', stagger: 0.5, duration: 0.6 }, 6.7)
        // final: composição volta a se assentar, com o dashboard em nova perspectiva
        .to(q('.pl-dash'), { rotationY: -14, rotationX: 6, rotation: 2, scale: 1.02, x: 10, duration: 2 }, 7.8)
        .to(q('.pl-tile'), { x: 0, y: 0, rotation: 0, stagger: 0.1, duration: 1.4 }, 8)
        .to(q('.pl-dash-bars i'), { scaleY: 1, duration: 1, transformOrigin: '50% 100%' }, 8.2)
        .to(q('.pl-title'), { y: 0, duration: 1.4 }, 8.2)
        .to(q('.pl-glow'), { opacity: 0.8, scale: 1, duration: 1.6 }, 8.2);
    });
    return () => { mm.revert(); window.scrollTo(0, 0); };
  }, []);

  /* ---------- Vida própria: entrada encadeada, flutuação, dados ao vivo e parallax com o mouse ---------- */
  useLayoutEffect(() => {
    const el = root.current; if (!el) return;
    const mm = gsap.matchMedia(); const q = gsap.utils.selector(el);
    mm.add('(prefers-reduced-motion: no-preference)', () => {
      // 1. Entrada encadeada (uma vez, ao abrir a tela)
      const ringPath = q('.pl-ring path')[0] as unknown as SVGPathElement | undefined;
      const ringLen = ringPath?.getTotalLength?.() || 600;
      const kpiNum = q('.pl-kpi-num')[0] as HTMLElement | undefined;
      const kpi = { v: 0 };
      const intro = gsap.timeline({ defaults: { ease: 'power3.out' } });
      intro.from(q('.pl-logo-mark'), { rotation: -25, scale: 0.4, autoAlpha: 0, duration: 0.9, ease: 'back.out(1.8)' }, 0)
        .from(q('.pl-logo-rule'), { scaleY: 0, duration: 0.5 }, 0.3)
        .from(q('.pl-logo-text b, .pl-logo-text small'), { x: -24, autoAlpha: 0, stagger: 0.1, duration: 0.6 }, 0.35)
        .from(q('.pl-aurora'), { autoAlpha: 0, duration: 1.6, ease: 'power1.out' }, 0)
        .from(q('.pl-dash-wrap'), { yPercent: 16, scale: 0.86, autoAlpha: 0, duration: 1.1 }, 0.3)
        .fromTo(ringPath || {}, { strokeDasharray: ringLen, strokeDashoffset: ringLen }, { strokeDashoffset: 0, duration: 1.4, ease: 'power2.inOut' }, 0.5)
        .from(q('.pl-line > span'), { yPercent: 110, stagger: 0.12, duration: 0.9 }, 0.45)
        .from(q('.pl-lead'), { y: 16, autoAlpha: 0, duration: 0.7 }, 0.85)
        .from(q('.pl-tile-pos'), { scale: 0, autoAlpha: 0, stagger: 0.1, duration: 0.7, ease: 'back.out(2)', clearProps: 'transform' }, 0.75)
        // os chips também são animados pela rolagem (y): aqui só opacidade e recorte, sem transform
        .fromTo(q('.pl-chip'), { autoAlpha: 0, clipPath: 'inset(0 100% 0 0 round 14px)' }, { autoAlpha: 1, clipPath: 'inset(0 0% 0 0 round 14px)', stagger: 0.12, duration: 0.7, clearProps: 'clipPath' }, 1)
        .from(q('.pl-kpi-badge'), { y: 20, scale: 0.8, autoAlpha: 0, duration: 0.6, ease: 'back.out(2)' }, 1.2)
        .to(kpi, { v: 128, duration: 1.6, ease: 'power2.out', onUpdate: () => { if (kpiNum) kpiNum.textContent = String(Math.round(kpi.v)); } }, 1.2);

      // 2. Movimento contínuo e sutil
      (q('.pl-float') as HTMLElement[]).forEach((float, i) => {
        gsap.to(float, { y: -9 - i * 2, rotation: i % 2 ? 2.5 : -2.5, duration: 2.6 + i * 0.45, ease: 'sine.inOut', yoyo: true, repeat: -1, delay: 1.4 + i * 0.25 });
      });
      gsap.to(q('.pl-dash-float'), { y: -10, duration: 3.6, ease: 'sine.inOut', yoyo: true, repeat: -1, delay: 1.2 });
      gsap.fromTo(q('.pl-ring-dot'), { rotation: -88 }, { rotation: 88, svgOrigin: '200 200', duration: 5, ease: 'sine.inOut', yoyo: true, repeat: -1 });

      // 3. Dashboard "ao vivo": barras, rosca, contador e notificações
      const bars = q('.pl-dash-bars i');
      const sets = [[38, 55, 46, 72, 88], [52, 40, 68, 60, 94], [44, 70, 58, 84, 76], [60, 48, 74, 66, 98]];
      const live = gsap.timeline({ repeat: -1, delay: 2.4 });
      sets.slice(1).concat([sets[0]]).forEach(set => {
        live.to(bars, { height: (i: number) => `${set[i]}%`, duration: 0.9, ease: 'power2.inOut', stagger: 0.06 }, '+=1.4');
      });
      gsap.to(q('.pl-dash-donut'), { '--p': 82, duration: 2.2, ease: 'sine.inOut', yoyo: true, repeat: -1, delay: 2 });
      const bump = gsap.timeline({ repeat: -1, delay: 4, repeatDelay: 3.2 });
      bump.call(() => { kpi.v += 1 + Math.round(Math.random() * 2); if (kpiNum) kpiNum.textContent = String(Math.round(kpi.v)); })
        .fromTo(q('.pl-kpi-num'), { scale: 1.25, color: '#FFB27E' }, { scale: 1, color: '#F5F7FA', duration: 0.6, ease: 'back.out(3)' });
      const toasts = q('.pl-toast');
      gsap.set(toasts, { autoAlpha: 0 });
      const feed = gsap.timeline({ repeat: -1, delay: 2.2 });
      toasts.forEach(t => {
        feed.fromTo(t, { y: 22, scale: 0.9, autoAlpha: 0 }, { y: 0, scale: 1, autoAlpha: 1, duration: 0.5, ease: 'back.out(1.8)' })
          .to(t, { y: -16, autoAlpha: 0, duration: 0.4, ease: 'power2.in' }, '+=2.4');
      });

      // 4. Parallax e brilho que seguem o mouse (só com mouse de verdade)
      if (!window.matchMedia('(pointer: fine)').matches) return;
      const wrap = q('.pl-dash-wrap')[0];
      gsap.set(wrap, { transformPerspective: 1200 });
      const rx = gsap.quickTo(wrap, 'rotationX', { duration: 0.9, ease: 'power3' });
      const ry = gsap.quickTo(wrap, 'rotationY', { duration: 0.9, ease: 'power3' });
      const tx = gsap.quickTo(q('.pl-tiles'), 'x', { duration: 1, ease: 'power3' });
      const ty = gsap.quickTo(q('.pl-tiles'), 'y', { duration: 1, ease: 'power3' });
      const ax = gsap.quickTo(q('.pl-blob'), 'x', { duration: 1.6, ease: 'power2' });
      const ay = gsap.quickTo(q('.pl-blob'), 'y', { duration: 1.6, ease: 'power2' });
      const onMove = (e: PointerEvent) => {
        const r = el.getBoundingClientRect();
        const nx = Math.max(-1, Math.min(1, ((e.clientX - r.left) / r.width) * 2 - 1));
        const ny = Math.max(-1, Math.min(1, ((e.clientY - r.top) / r.height) * 2 - 1));
        ry(nx * 7); rx(-ny * 5); tx(nx * 16); ty(ny * 12); ax(-nx * 30); ay(-ny * 22);
        el.style.setProperty('--mx', `${e.clientX - r.left}px`); el.style.setProperty('--my', `${e.clientY - r.top}px`);
      };
      window.addEventListener('pointermove', onMove, { passive: true });
      return () => window.removeEventListener('pointermove', onMove);
    });
    return () => mm.revert();
  }, []);

  /* ---------- Clique: destaque animado do recurso ---------- */
  const open = useCallback((id: FeatureId, event: React.MouseEvent<HTMLElement>) => {
    const hero = root.current; if (!hero) return;
    const h = hero.getBoundingClientRect(); const r = event.currentTarget.getBoundingClientRect();
    originRef.current = { x: r.left + r.width / 2 - h.left, y: r.top + r.height / 2 - h.top };
    triggerRef.current = event.currentTarget;
    const target = event.currentTarget;
    if (!reducedMotion()) gsap.fromTo(target, { scale: 0.92 }, { scale: 1, duration: 0.5, ease: 'elastic.out(1.2,0.4)', clearProps: 'scale' });
    closingRef.current = false;
    setActive(id);
  }, []);

  const close = useCallback(() => {
    const spot = spotRef.current; if (!spot || closingRef.current) return;
    closingRef.current = true;
    const done = () => { setActive(null); closingRef.current = false; triggerRef.current?.focus({ preventScroll: true }); };
    if (reducedMotion()) { done(); return; }
    gsap.to(spot, { autoAlpha: 0, scale: 0.97, duration: 0.25, ease: 'power2.in', onComplete: done });
  }, []);

  const step = useCallback((dir: 1 | -1) => {
    setActive(current => {
      if (!current) return current;
      const i = FEATURES.findIndex(f => f.id === current);
      return FEATURES[(i + dir + FEATURES.length) % FEATURES.length].id;
    });
  }, []);

  useLayoutEffect(() => {
    const spot = spotRef.current; if (!active || !spot) return;
    const feature = byId(active);
    const ctx = gsap.context(() => {
      const q = gsap.utils.selector(spot);
      spot.querySelector<HTMLElement>('.pl-spot-close')?.focus({ preventScroll: true });
      if (reducedMotion()) { gsap.set(spot, { autoAlpha: 1 }); return; }
      const { x, y } = originRef.current;
      const tl = gsap.timeline();
      gsap.set(spot, { autoAlpha: 1, scale: 1 });
      tl.fromTo(q('.pl-spot-burst'), { left: x, top: y, scale: 0, opacity: 1 }, { scale: 1, opacity: 1, duration: 0.55, ease: 'power3.in' }, 0)
        .fromTo(q('.pl-spot-panel'), { clipPath: `circle(0px at ${x}px ${y}px)` }, { clipPath: `circle(150% at ${x}px ${y}px)`, duration: 0.75, ease: 'power3.inOut' }, 0.15)
        .to(q('.pl-spot-burst'), { opacity: 0, duration: 0.4 }, 0.6)
        .from(q('.pl-spot-kicker'), { y: 16, autoAlpha: 0, duration: 0.4 }, 0.55)
        .from(q('.pl-spot-title span'), { yPercent: 110, rotation: 4, autoAlpha: 0, stagger: 0.05, duration: 0.55, ease: 'power3.out' }, 0.6)
        .from(q('.pl-spot-text, .pl-spot-points li, .pl-spot-nav'), { y: 18, autoAlpha: 0, stagger: 0.08, duration: 0.4 }, 0.85)
        .from(q('.pl-spot-visual'), { scale: 0.85, rotationY: -18, autoAlpha: 0, transformPerspective: 900, duration: 0.7, ease: 'back.out(1.4)' }, 0.65);
      const visual = spot.querySelector<HTMLElement>('.pl-spot-visual');
      if (visual) playVisual(tl, visual, feature.visual, 1.1);
    }, spot);
    return () => ctx.revert();
  }, [active]);

  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
      if (e.key === 'ArrowRight') step(1);
      if (e.key === 'ArrowLeft') step(-1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, close, step]);

  const feature = active ? byId(active) : null;
  const btn = (id: FeatureId) => ({ type: 'button' as const, onClick: (e: React.MouseEvent<HTMLElement>) => open(id, e), 'aria-haspopup': 'dialog' as const });

  return (
    <section className="pl-hero" ref={root} aria-label="Conheça o PULSE CRM">
      <PulseLogo/>

      <div className="pl-aurora" aria-hidden="true">
        <span className="pl-blob pl-blob-a"/><span className="pl-blob pl-blob-b"/><span className="pl-blob pl-blob-c"/>
        <span className="pl-cursor-glow"/>
        {PARTICLES.map((p, i) => <i key={i} className="pl-particle" style={{ left: `${p[0]}%`, ['--d' as string]: `${p[1]}s`, ['--t' as string]: `${p[2]}s`, ['--s' as string]: p[3] }}/>)}
      </div>

      <div className="pl-stage">
        <span className="pl-glow" aria-hidden="true"/>
        <span className="pl-ring-wrap" aria-hidden="true"><svg className="pl-ring" viewBox="0 0 400 400">
          <defs><linearGradient id="pl-ring-g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#FF8A3D" stopOpacity="0"/><stop offset=".55" stopColor="#FF8A3D"/><stop offset="1" stopColor="#FFC08A" stopOpacity=".2"/></linearGradient></defs>
          <path d="M200 8a192 192 0 0 1 0 384" fill="none" stroke="url(#pl-ring-g)" strokeWidth="3" strokeLinecap="round"/>
          <circle className="pl-ring-dot" cx="392" cy="200" r="5" fill="#FFD2B0"/>
        </svg></span>

        <span className="pl-dash-wrap">
        <span className="pl-dash-float">
        <button {...btn('overview')} className="pl-dash" aria-label="Visão geral do painel: ver animação">
          <span className="pl-dash-side" aria-hidden="true">
            <span className="pl-dash-wa"><WhatsAppGlyph size={20}/></span>
            <i/><i/><i/><i/>
          </span>
          <span className="pl-dash-list" aria-hidden="true">
            <b>Conversas</b>
            <span className="pl-dash-row"><i/>Ana Souza</span>
            <span className="pl-dash-row hot"><i/>Bruno Lima<em>novo lead</em></span>
            <span className="pl-dash-row"><i/>Carla Dias</span>
            <span className="pl-dash-row"><i/>Diego Alves</span>
            <span className="pl-dash-row"><i/>Elisa Rocha</span>
          </span>
          <span className="pl-dash-main" aria-hidden="true">
            <b>Desempenho do dia</b>
            <span className="pl-dash-chart">
              <span className="pl-dash-bars"><i style={{ height: '38%' }}/><i style={{ height: '55%' }}/><i style={{ height: '46%' }}/><i style={{ height: '72%' }}/><i style={{ height: '88%' }}/></span>
              <span className="pl-dash-donut"/>
            </span>
            <b>Oportunidades</b>
            <span className="pl-dash-line"><i style={{ width: '72%' }}/></span>
            <span className="pl-dash-line"><i style={{ width: '48%' }}/></span>
          </span>
          <span className="pl-shine" aria-hidden="true"/>
        </button>
        <span className="pl-kpi-badge" aria-hidden="true"><small>Atendimentos hoje</small><b className="pl-kpi-num">128</b><em>▲ 12%</em></span>
        <span className="pl-toasts" aria-hidden="true">
          {TOASTS.map(t => <span key={t.text} className="pl-toast"><span className={`pl-toast-ico ${t.tone}`}>{t.icon}</span><span><b>{t.title}</b><small>{t.text}</small></span></span>)}
        </span>
        </span>
        </span>

        <span className="pl-tiles">
          <span className="pl-tile-pos pl-tile-1"><span className="pl-float"><button {...btn('whatsapp')} className="pl-tile" aria-label="WhatsApp integrado: ver animação"><span className="pl-wa"><WhatsAppGlyph size={34}/></span><span className="pl-ping" aria-hidden="true">3</span></button></span></span>
          <span className="pl-tile-pos pl-tile-2"><span className="pl-float"><button {...btn('reports')} className="pl-tile" aria-label="Relatórios: ver animação"><ChartNoAxesColumn size={32} strokeWidth={3} color="#FF8A3D" aria-hidden="true"/></button></span></span>
          <span className="pl-tile-pos pl-tile-3"><span className="pl-float"><button {...btn('team')} className="pl-tile" aria-label="Equipe e fila: ver animação"><Users size={32} strokeWidth={2.4} color="#FFFFFF" aria-hidden="true"/></button></span></span>
          <span className="pl-tile-pos pl-tile-4"><span className="pl-float"><button {...btn('agenda')} className="pl-tile" aria-label="Atividades e agenda: ver animação"><CalendarDays size={30} strokeWidth={2.4} color="#FFFFFF" aria-hidden="true"/></button></span></span>
        </span>
      </div>

      <div className="pl-copy">
        <h2 className="pl-title"><span className="pl-line"><span>Atendimento e vendas</span></span><span className="pl-line"><span>no <em>mesmo ritmo.</em></span></span></h2>
        <p className="pl-lead">WhatsApp, funil de oportunidades, SLA ao vivo e um copiloto de IA que ajuda sua equipe a fechar mais.</p>
        <div className="pl-chips">
          <button {...btn('realtime')} className="pl-chip"><span><Zap size={22} fill="#FF8A3D" color="#FF8A3D" aria-hidden="true"/></span>Atendimento<br/>em tempo real</button>
          <button {...btn('leads')} className="pl-chip"><span><Filter size={22} fill="#FF8A3D" color="#FF8A3D" aria-hidden="true"/></span>Gestão de<br/>leads e vendas</button>
          <button {...btn('sla')} className="pl-chip"><span><ChartNoAxesColumn size={22} strokeWidth={3} color="#FF8A3D" aria-hidden="true"/></span>Painel do<br/>supervisor com SLA</button>
        </div>
      </div>

      <div className="pl-hint" aria-hidden="true"><MousePointerClick size={16}/> Clique nos elementos · role para explorar</div>
      <div className="pl-progress" aria-hidden="true"><span className="pl-progress-fill"/></div>

      {feature && (
        <div className="pl-spot" ref={spotRef} role="dialog" aria-modal="false" aria-labelledby="pl-spot-title">
          <span className="pl-spot-burst" aria-hidden="true"/>
          <div className="pl-spot-panel">
            <button type="button" className="pl-spot-close" onClick={close} aria-label="Fechar destaque"><X size={22}/></button>
            <div className="pl-spot-visual" aria-hidden="true"><FeatureVisual key={feature.id} visual={feature.visual}/></div>
            <div className="pl-spot-body">
              <small className="pl-spot-kicker">{feature.kicker}</small>
              <h3 className="pl-spot-title" id="pl-spot-title">{feature.title.split(' ').map((w, i, all) => <span key={i}>{w}{i < all.length - 1 ? '\u00a0' : ''}</span>)}</h3>
              <p className="pl-spot-text">{feature.text}</p>
              <ul className="pl-spot-points">{feature.points.map(p => <li key={p}>{p}</li>)}</ul>
              <div className="pl-spot-nav">
                <button type="button" onClick={() => step(-1)} aria-label="Recurso anterior"><ChevronLeft size={18}/></button>
                <span>{FEATURES.findIndex(f => f.id === feature.id) + 1} / {FEATURES.length}</span>
                <button type="button" onClick={() => step(1)} aria-label="Próximo recurso"><ChevronRight size={18}/></button>
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
