// Gancho de resolução de módulos: o pacote do Baileys passa a apontar para o dublê.
const FAKE = new URL('./baileys.mjs', import.meta.url).href;

export async function resolve(specifier, context, nextResolve) {
  if (specifier === '@whiskeysockets/baileys') return { url: FAKE, shortCircuit: true };
  return nextResolve(specifier, context);
}
