export class VaultProblem extends Error {
  readonly kind: 'missing' | 'conflict' | 'invalid' | 'locked';
  constructor(kind: VaultProblem['kind'], message: string, options?: ErrorOptions) {
    super(message, options);
    this.kind = kind;
  }
}
