export class PaymentError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = 'PaymentError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}
export const invalid = (msg, details) => new PaymentError('validation_error', msg, details);
