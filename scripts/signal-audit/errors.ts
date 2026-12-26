export class InvalidInputError extends Error {
  readonly exitCode = 2;

  constructor(message: string) {
    super(message);
    this.name = "InvalidInputError";
  }
}
