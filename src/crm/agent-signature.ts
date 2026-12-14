// Nome do atendente nas mensagens que o cliente recebe pelo WhatsApp (pedido do Pedro, 14/12).
// Formato do WhatsApp: primeiro nome em negrito, dois-pontos e quebra de linha antes do texto:
//   *Ana:*
//   Olá, tudo bem?
// O texto assinado é o que vai ao WhatsApp e o que fica gravado na conversa (o eco do envio
// chega igual). A tela do CRM separa a assinatura com splitAgentSignature para mostrar o nome
// como rótulo, sem os asteriscos.

/** Primeiro nome do atendente, sem caracteres que quebrariam o negrito do WhatsApp. */
export function agentFirstName(name: string | undefined | null) {
  const first = String(name || '').replace(/[*_~`]/g, '').trim().split(/\s+/)[0] || '';
  return first.slice(0, 40);
}

const SIGNATURE = /^\*([^*\n]{1,40}):\*\n/;

/** Prefixa o texto com o nome do atendente. Sem nome, ou já assinado, devolve o texto como está. */
export function signWithAgentName(text: string, name: string | undefined | null) {
  const first = agentFirstName(name);
  if (!first || SIGNATURE.test(text)) return text;
  return `*${first}:*\n${text}`;
}

/** Separa a assinatura do texto para exibir no CRM. */
export function splitAgentSignature(text: string): { agent: string | null; body: string } {
  const match = SIGNATURE.exec(text || '');
  if (!match) return { agent: null, body: text };
  return { agent: match[1], body: text.slice(match[0].length) };
}
