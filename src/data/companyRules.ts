// Per-company rules switched on in Setup & Administration -> Company Options (all off by default, so a company that
// never opens that screen keeps the standard behaviour). Mirrored for the server in server/company-rules.cjs.
import type { CompanyOptions, Employee, SalaryPaymentMethod } from '../types';
import { employeeCodePrefixError } from './masterCodes';

export const SALARY_PAYMENT_METHODS: SalaryPaymentMethod[] = ['Bank', 'Cash', 'Cheque'];

/** Why `code` cannot be used as an employee code under the company's rule; undefined when it is fine. */
export function employeeCodeRuleError(code: string, companyName: string | undefined, options: CompanyOptions = {}): string | undefined {
  const value = code.trim();
  if (!options.numericEmployeeCode) return employeeCodePrefixError(value, companyName);
  if (!value) return 'Enter the employee code (Folio No.).';
  if (!/^\d+$/.test(value)) return 'Employee code (Folio No.) must contain digits only.';
  const digits = Number(options.numericEmployeeCodeDigits || 0);
  if (digits > 0 && value.length !== digits) return `Employee code (Folio No.) must be exactly ${digits} digits, e.g. ${'1'.padStart(digits, '0')}.`;
  return undefined;
}

const hasBankDetails = (employee: Partial<Employee>) => Boolean(String(employee.bankName || '').trim() && String(employee.bankAccountNumber || '').trim());

/**
 * How an employee's salary is paid. Without the `bankDetailsOptional` option every employee is paid by bank, as
 * before (the lite edition's "blank bank = cash" stays as it was: `bankPayroll` false). With it, the employee's own
 * choice counts; an employee saved before the option existed is Bank when bank details are present, otherwise Cash.
 */
export function paymentMethodOf(employee: Partial<Employee>, options: CompanyOptions = {}, bankPayroll = true): SalaryPaymentMethod {
  if (!options.bankDetailsOptional) return bankPayroll || hasBankDetails(employee) ? 'Bank' : 'Cash';
  if (employee.paymentMethod && SALARY_PAYMENT_METHODS.includes(employee.paymentMethod)) return employee.paymentMethod;
  return hasBankDetails(employee) ? 'Bank' : 'Cash';
}

/** Payslips paid by bank: the rows of the bank advice. Payslips from before payment methods existed are Bank. */
export const isBankPayslip = (payslip: { paymentMethod?: SalaryPaymentMethod }) => !payslip.paymentMethod || payslip.paymentMethod === 'Bank';

export interface AllowanceSplit { basic: number; houseRent: number; conveyance: number; medical: number }

/**
 * Splits a gross monthly package into basic and fixed allowances. Standard: 50 / 30 / 10 / 10. With
 * `medicalPercentOfBasic`, medical is that percentage of basic; house rent and conveyance either stay as in the
 * standard split (`medicalKeepOtherAllowances`, the package grows) or share what is left of the same gross 3:1.
 */
export function splitPackage(gross: number, options: CompanyOptions = {}): AllowanceSplit {
  const basic = gross * 0.5;
  const percent = Number(options.medicalPercentOfBasic || 0);
  if (!(percent > 0)) return { basic, houseRent: gross * 0.3, conveyance: gross * 0.1, medical: gross * 0.1 };
  const medical = basic * percent / 100;
  if (options.medicalKeepOtherAllowances) return { basic, houseRent: gross * 0.3, conveyance: gross * 0.1, medical };
  const rest = Math.max(0, gross - basic - medical);
  return { basic, houseRent: rest * 0.75, conveyance: rest * 0.25, medical };
}

/** Labels for the split shown on the employee form, e.g. "50/30/10/10" or "Medical 12% of basic". */
export function splitDescription(options: CompanyOptions = {}): { title: string; medical: string; houseRent: string; conveyance: string } {
  const percent = Number(options.medicalPercentOfBasic || 0);
  if (!(percent > 0)) return { title: '50/30/10/10', medical: 'Medical (10% exempt)', houseRent: 'House Rent (30%)', conveyance: 'Conveyance (10%)' };
  return options.medicalKeepOtherAllowances
    ? { title: `medical ${percent}% of basic, other allowances standard`, medical: `Medical (${percent}% of basic)`, houseRent: 'House Rent (30%)', conveyance: 'Conveyance (10%)' }
    : { title: `medical ${percent}% of basic, same gross`, medical: `Medical (${percent}% of basic)`, houseRent: 'House Rent (rest ×¾)', conveyance: 'Conveyance (rest ×¼)' };
}
