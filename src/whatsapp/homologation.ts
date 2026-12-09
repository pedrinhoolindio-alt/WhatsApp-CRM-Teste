/**
 * Política explícita de homologação: impede qualquer tentativa de abrir ou retomar
 * uma sessão real do WhatsApp enquanto o ambiente estiver isolado.
 */
export function isWhatsAppHomologationMode(env: NodeJS.ProcessEnv | Record<string, string | undefined>): boolean {
  return env.CRM_HOMOLOGATION_MODE === 'true';
}

export function canStartWhatsApp(env: NodeJS.ProcessEnv | Record<string, string | undefined>): boolean {
  return !isWhatsAppHomologationMode(env);
}

export function canResumeWhatsAppSession(env: NodeJS.ProcessEnv | Record<string, string | undefined>): boolean {
  return canStartWhatsApp(env);
}
