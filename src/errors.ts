/** Erreur à montrer telle quelle à la personne. */
export class UserError extends Error {
  readonly status: number
  constructor(message: string, status = 400) {
    super(message)
    this.status = status
  }
}
