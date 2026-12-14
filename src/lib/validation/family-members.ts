import { z } from "zod";
import { shortTextSchema } from "./common";
import { requiredId, trimString } from "./fields";

const MAX_MEMBER_NAME = 120;
const MAX_EMAIL = 254;
export const MIN_PASSWORD = 8;
export const MAX_PASSWORD = 72; // Supabase Auth (bcrypt) limit

const emailValidator = z.email();

/** Trimmed + lowercased. `""` is allowed (handlers treat it as "no email"); otherwise a valid address. */
export const emailField = z
  .string({ error: "Email inválido." })
  .trim()
  .toLowerCase()
  .max(MAX_EMAIL, "Email demasiado longo.")
  .refine((value) => value === "" || emailValidator.safeParse(value).success, "Email inválido.");

const roleField = z.enum(["owner", "member"], { error: "Função inválida." });
// Real values of `family_members.kind` in this codebase (FamilyMemberKind).
const kindField = z.enum(["human", "system"], { error: "Tipo de membro inválido." });

const tooShort = `A palavra-passe deve ter pelo menos ${MIN_PASSWORD} caracteres.`;
const tooLong = `A palavra-passe deve ter no máximo ${MAX_PASSWORD} caracteres.`;

/** Trimmed, empty = not provided. Only the length is checked; the value is never logged or echoed. */
const rawPasswordField = z
  .string({ error: "Palavra-passe inválida." })
  .nullish()
  .transform((value) => (value ?? "").trim())
  .refine((value) => value.length <= MAX_PASSWORD, tooLong);

const passwordField = rawPasswordField.refine((value) => value === "" || value.length >= MIN_PASSWORD, tooShort);

/** The minimum length applies to system users only (humans never send a password; it is ignored). */
export const createMemberSchema = z
  .object({
    familyId: requiredId,
    name: shortTextSchema(MAX_MEMBER_NAME),
    email: emailField.nullish().transform((value) => value ?? ""),
    password: rawPasswordField,
    role: roleField.default("member"),
    kind: kindField.default("human"),
  })
  .superRefine((value, ctx) => {
    if (value.kind === "system" && value.password !== "" && value.password.length < MIN_PASSWORD) {
      ctx.addIssue({ code: "custom", path: ["password"], message: tooShort });
    }
  });

/** `name` empty was always ignored (not an error); `email: null` means "unlink". */
export const updateMemberSchema = z.object({
  memberId: requiredId,
  name: z
    .preprocess((value) => {
      const trimmed = trimString(value);
      return trimmed === "" ? undefined : trimmed;
    }, shortTextSchema(MAX_MEMBER_NAME).optional()),
  role: roleField.optional(),
  email: emailField.nullable().optional(),
  password: passwordField,
});

export const deleteMemberSchema = z.object({ memberId: requiredId });
