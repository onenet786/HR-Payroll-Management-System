import test from 'node:test';
import assert from 'node:assert/strict';
import { employeeCodeRuleError, isBankPayslip, paymentMethodOf, splitPackage } from './companyRules';
import { calculateFbrSalarySplit } from './defaults';
import { payrollPreflight } from './payrollPreflight';

test('employee code: prefix rule by default, Folio No. digits when switched on', () => {
  assert.equal(employeeCodeRuleError('1234', 'OneNet Solutions', {}) !== undefined, true);
  assert.equal(employeeCodeRuleError('1234', 'OneNet Solutions', { numericEmployeeCode: true }), undefined);
  assert.match(employeeCodeRuleError('', 'X', { numericEmployeeCode: true }) || '', /Enter the employee code/);
  assert.match(employeeCodeRuleError('12A', 'X', { numericEmployeeCode: true }) || '', /digits only/);
  assert.match(employeeCodeRuleError('123', 'X', { numericEmployeeCode: true, numericEmployeeCodeDigits: 4 }) || '', /exactly 4 digits/);
  assert.equal(employeeCodeRuleError('0123', 'X', { numericEmployeeCode: true, numericEmployeeCodeDigits: 4 }), undefined);
});

test('salary split: standard 50/30/10/10, or medical as % of basic', () => {
  assert.deepEqual(splitPackage(100000), { basic: 50000, houseRent: 30000, conveyance: 10000, medical: 10000 });
  const sameGross = splitPackage(100000, { medicalPercentOfBasic: 12 });
  assert.equal(sameGross.medical, 6000);
  assert.equal(sameGross.basic + sameGross.houseRent + sameGross.conveyance + sameGross.medical, 100000);
  assert.equal(sameGross.houseRent, 33000);
  assert.equal(sameGross.conveyance, 11000);
  assert.deepEqual(splitPackage(100000, { medicalPercentOfBasic: 12, medicalKeepOtherAllowances: true }), { basic: 50000, houseRent: 30000, conveyance: 10000, medical: 6000 });
  const kept = calculateFbrSalarySplit(100000, false, undefined, 37000, { medicalPercentOfBasic: 12, medicalKeepOtherAllowances: true });
  assert.equal(kept.medicalAllowance, 6000);
  assert.equal(kept.houseRentAllowance, 30000);
});

test('payment method: bank by default, cash when bank details are optional and blank', () => {
  assert.equal(paymentMethodOf({}, {}), 'Bank');
  assert.equal(paymentMethodOf({}, {}, false), 'Cash');
  assert.equal(paymentMethodOf({}, { bankDetailsOptional: true }), 'Cash');
  assert.equal(paymentMethodOf({ bankName: 'HBL', bankAccountNumber: '1' }, { bankDetailsOptional: true }), 'Bank');
  assert.equal(paymentMethodOf({ paymentMethod: 'Cheque', bankName: 'HBL', bankAccountNumber: '1' }, { bankDetailsOptional: true }), 'Cheque');
  assert.equal(isBankPayslip({}), true);
  assert.equal(isBankPayslip({ paymentMethod: 'Cash' }), false);
});

test('preflight: a cash employee is no bank issue when bank details are optional', () => {
  const employee = { id: 'e1', fullName: 'A', cnic: '42101-1234567-1', bankName: '', bankAccountNumber: '', status: 'Active', fbrEnabled: false } as never;
  const sheet = { employeeId: 'e1', payrollRunId: 'r', netSalary: 40000 } as never;
  assert.ok(payrollPreflight([employee], [sheet], []).some(item => item.code === 'MISSING_BANK' && item.severity === 'Critical'));
  const config = { companyOptions: { bankDetailsOptional: true } } as never;
  assert.ok(!payrollPreflight([employee], [sheet], [], undefined, config).some(item => item.code === 'MISSING_BANK'));
});
