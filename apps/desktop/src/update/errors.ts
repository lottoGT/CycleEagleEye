/** 給人看的失敗：message 說原因，next 說下一步 */
export class UpdateError extends Error {
  constructor(
    message: string,
    readonly next: string,
  ) {
    super(message);
    this.name = 'UpdateError';
  }
}
