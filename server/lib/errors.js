'use strict';
// Errors carry a stable code; the client translates the code into the user's language.
class AppError extends Error {
  constructor(code, status = 400, params = {}) {
    super(code);
    this.code = code;
    this.statusCode = status;
    this.params = params;
  }
}
const fail = (code, status = 400, params) => { throw new AppError(code, status, params); };
module.exports = { AppError, fail };
