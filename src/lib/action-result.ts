import { type DomainErrorCode, domainErrorKey, isDomainError } from "@/domain/errors";
import { t } from "@/i18n/es";

/** Failure of a server action: a message in Spanish and, when known, the field it is about. */
export type ActionFailure<Field extends string = string> = {
  ok: false;
  error: string;
  field?: Field;
};

/** What a server action returns to the client component that called it. */
export type ActionResult<Data extends object = object, Field extends string = string> =
  | ({ ok: true } & Data)
  | ActionFailure<Field>;

/**
 * Turns a `DomainError` thrown by a service into an `ActionFailure` with its Spanish message.
 * Anything else is rethrown: an unexpected error must not be shown as a validation message.
 */
export function domainFailure<Field extends string = string>(
  error: unknown,
  fieldByCode: Partial<Record<DomainErrorCode, Field>> = {},
): ActionFailure<Field> {
  if (!isDomainError(error)) throw error;
  const field = fieldByCode[error.code];
  return {
    ok: false,
    error: t(domainErrorKey(error.code), error.params),
    ...(field ? { field } : {}),
  };
}
