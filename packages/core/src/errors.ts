/** No existe lo pedido (acción, borrador, etc.): la API responde 404. */
export class NotFoundError extends Error {
  override name = "NotFoundError";
}

/** El estado actual no permite la operación (no está pendiente, venció, cambió el hash): 409. */
export class ConflictError extends Error {
  override name = "ConflictError";
}

/** Los datos no cumplen una regla del dominio: 400. */
export class ValidationError extends Error {
  override name = "ValidationError";
}

/**
 * La red externa no publicó (no está conectada, rechazó el pedido o no respondió).
 * El mensaje viene del proveedor y sirve al humano: la API lo muestra con 502.
 */
export class PublishError extends Error {
  override name = "PublishError";
}

/**
 * El pedido salió hacia la red o el conector y no se sabe si tuvo efecto (se cortó
 * la conexión, no respondió a tiempo o contestó un error del servidor). Nunca se
 * reintenta solo: repetirlo podría enviar lo mismo dos veces.
 */
export class UncertainResultError extends PublishError {
  override name = "UncertainResultError";
}

/**
 * El pedido seguro que no salió (por ejemplo, la conexión se rechazó antes de
 * mandar nada). Con `retryable`, la falla es pasajera y se puede volver a intentar
 * sin riesgo de duplicar; sin él (credenciales malas, destinatario inválido) no.
 */
export class NotSentError extends PublishError {
  override name = "NotSentError";
  constructor(
    message: string,
    readonly retryable: boolean,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

export class ActionNotFoundError extends NotFoundError {
  override name = "ActionNotFoundError";
  constructor(id: string) {
    super(`Action not found: ${id}`);
  }
}

export class ActionStateError extends ConflictError {
  override name = "ActionStateError";
}

export class DraftNotFoundError extends NotFoundError {
  override name = "DraftNotFoundError";
  constructor(id: string) {
    super(`Draft not found: ${id}`);
  }
}
