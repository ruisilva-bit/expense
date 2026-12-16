export const MIN_PASSWORD_LENGTH = 8;

/** Returns a PT-PT error message, or null when the password and its confirmation are valid. */
export function validatePassword(password: string, confirm: string): string | null {
  if (password.length < MIN_PASSWORD_LENGTH) {
    return `A palavra-passe deve ter pelo menos ${MIN_PASSWORD_LENGTH} caracteres.`;
  }
  if (password !== confirm) {
    return "As palavras-passe não coincidem.";
  }
  return null;
}
