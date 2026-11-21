import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CustomerService } from '../../src/modules/customers/services/CustomerService.js';
import { ServicePlanService } from '../../src/modules/plans/services/ServicePlanService.js';
import { AppError } from '../../src/core/errors/AppError.js';
import { ERROR_CODES } from '../../src/core/errors/errorCodes.js';

describe('Customer & Plan Service Validation', () => {
  const dummyPool = {
    connect: async () => ({
      query: async () => ({ rows: [], rowCount: 0 }),
      release: () => {},
    }),
  };

  it('createPlan menolak format kode tidak valid', async () => {
    const service = new ServicePlanService(dummyPool as any);
    await assert.rejects(
      service.createPlan({
        kode: 'invalid code!',
        nama: 'Plan Test',
        serviceType: 'pppoe',
        speedDownKbps: 10000,
        speedUpKbps: 5000,
        mikrotikProfileName: 'profile1',
        monthlyPriceIdr: 100000n,
      }),
      (err: unknown) => {
        assert.ok(err instanceof AppError);
        assert.equal(err.code, ERROR_CODES.VALIDATION_FAILED);
        return true;
      },
    );
  });

  it('createPlan menolak speed up lebih besar dari speed down', async () => {
    const service = new ServicePlanService(dummyPool as any);
    await assert.rejects(
      service.createPlan({
        kode: 'PLAN10',
        nama: 'Plan Test',
        serviceType: 'pppoe',
        speedDownKbps: 5000,
        speedUpKbps: 10000,
        mikrotikProfileName: 'profile1',
        monthlyPriceIdr: 100000n,
      }),
      (err: unknown) => {
        assert.ok(err instanceof AppError);
        assert.equal(err.code, ERROR_CODES.VALIDATION_FAILED);
        return true;
      },
    );
  });

  it('createCustomer menolak nomor telepon salah format', async () => {
    const service = new CustomerService(dummyPool as any);
    await assert.rejects(
      service.createCustomer({
        fullName: 'Budi Santoso',
        phone: '123', // terlalu pendek
        planId: 1n,
      }),
      (err: unknown) => {
        assert.ok(err instanceof AppError);
        assert.equal(err.code, ERROR_CODES.VALIDATION_FAILED);
        return true;
      },
    );
  });

  it('updateCustomerStatus menolak status di luar CHECK constraint', async () => {
    const service = new CustomerService(dummyPool as any);
    await assert.rejects(
      service.updateCustomerStatus('random-uuid', 'status_palsu'),
      (err: unknown) => {
        assert.ok(err instanceof AppError);
        assert.equal(err.code, ERROR_CODES.VALIDATION_FAILED);
        return true;
      },
    );
  });
});
