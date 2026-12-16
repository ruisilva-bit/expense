/**
 * Maps the (English) messages returned by Supabase Auth to PT-PT texts shown in the UI.
 * Unknown messages fall back to a generic text instead of leaking English or internals.
 */
const KNOWN: Array<[RegExp, string]> = [
  [/invalid login credentials/i, "Email ou palavra-passe incorretos."],
  [/email not confirmed/i, "Confirme o seu email antes de iniciar sessão."],
  [/user already registered|already been registered/i, "Já existe uma conta com este email."],
  [/password should be at least (\d+)/i, "A palavra-passe é demasiado curta."],
  [/unable to validate email|invalid format|valid email/i, "Indique um email válido."],
  [/rate limit|too many requests|security purposes/i, "Demasiadas tentativas. Aguarde um pouco e tente novamente."],
  [/network|failed to fetch/i, "Sem ligação. Verifique a rede e tente novamente."],
];

export function authErrorMessage(message: string | null | undefined, fallback: string): string {
  if (!message) return fallback;
  for (const [pattern, text] of KNOWN) {
    if (pattern.test(message)) return text;
  }
  return fallback;
}
