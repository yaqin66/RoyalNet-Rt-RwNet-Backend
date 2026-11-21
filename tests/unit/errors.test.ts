import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { AppError, isAppError } from '../../src/core/errors/AppError.js';
import { ERROR_CODES } from '../../src/core/errors/errorCodes.js';

describe('AppError', () => {
  it('membawa code, status, dan details', () => {
    const error = new AppError(ERROR_CODES.VALIDATION_FAILED, 422, 'Tidak valid', {
      field: 'phone',
    });

    assert.equal(error.code, ERROR_CODES.VALIDATION_FAILED);
    assert.equal(error.httpStatus, 422);
    assert.equal(error.message, 'Tidak valid');
    assert.equal(error.details?.['field'], 'phone');
    assert.equal(error.isOperational, true);
    assert.ok(error instanceof Error);
  });

  it('toJSON menyertakan details hanya bila ada', () => {
    const withDetails = new AppError(ERROR_CODES.CONFLICT, 409, 'Konflik', { id: 1 });
    assert.deepEqual(withDetails.toJSON(), {
      error: { code: ERROR_CODES.CONFLICT, message: 'Konflik', details: { id: 1 } },
    });

    const withoutDetails = new AppError(ERROR_CODES.NOT_FOUND, 404, 'Hilang');
    assert.deepEqual(withoutDetails.toJSON(), {
      error: { code: ERROR_CODES.NOT_FOUND, message: 'Hilang' },
    });
  });

  it('isAppError membedakan AppError dari Error biasa', () => {
    assert.equal(isAppError(new AppError(ERROR_CODES.INTERNAL, 500, 'x')), true);
    assert.equal(isAppError(new Error('x')), false);
    assert.equal(isAppError(null), false);
    assert.equal(isAppError('x'), false);
  });
});
