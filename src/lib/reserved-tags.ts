// Tags reservadas que só o servidor pode acrescentar às descrições.
// Função pura (sem `server-only`) para poder ser testada com node:test.
const RESERVED_TAG = /\[(goal|goal-move|transfer|recurring|loan|members):[^\]]*\]/gi;

/**
 * Remove tags reservadas do sistema de texto vindo do utilizador.
 * Aplicar ANTES de o servidor acrescentar as suas próprias tags.
 */
export function stripReservedTags(text: string | null | undefined): string {
  if (!text) return "";
  return text.replace(RESERVED_TAG, " ").replace(/\s{2,}/g, " ").trim();
}
