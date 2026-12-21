// Per-company rules switched on in Setup & Administration -> Company Options (stat_config.data.companyOptions).
// Mirrors src/data/companyRules.ts; every rule is off by default, so a company that never opens that screen keeps the
// standard behaviour.

const PAYMENT_METHODS = ['Bank', 'Cash', 'Cheque'];

async function loadCompanyOptions(db) {
  const result = await db.query(`SELECT data FROM stat_config ORDER BY updated_at DESC NULLS LAST LIMIT 1`).catch(() => ({ rows: [] }));
  const options = result.rows[0]?.data?.companyOptions;
  return options && typeof options === 'object' ? options : {};
}

/** Under the numeric (Folio No.) rule: digits only, with the configured length. Null when the rule is off. */
function numericEmployeeCodeAllowed(code, options = {}) {
  if (!options.numericEmployeeCode) return null;
  const value = String(code || '').trim();
  if (!/^\d+$/.test(value)) return false;
  const digits = Number(options.numericEmployeeCodeDigits || 0);
  return !(digits > 0 && value.length !== digits);
}

const hasBankDetails = employee => Boolean(String(employee?.bankName || '').trim() && String(employee?.bankAccountNumber || '').trim());

function paymentMethodOf(employee, options = {}, bankPayroll = true) {
  if (!options.bankDetailsOptional) return bankPayroll || hasBankDetails(employee) ? 'Bank' : 'Cash';
  if (PAYMENT_METHODS.includes(employee?.paymentMethod)) return employee.paymentMethod;
  return hasBankDetails(employee) ? 'Bank' : 'Cash';
}

/** Whether the employee's bank name and account number must be present before payroll is approved. */
const bankDetailsRequired = (employee, options = {}, bankPayroll = true) =>
  options.bankDetailsOptional ? paymentMethodOf(employee, options, bankPayroll) === 'Bank' : bankPayroll;

/** Payslips on the bank advice. Payslips from before payment methods existed are Bank. */
const isBankPayslip = payslip => !payslip?.paymentMethod || payslip.paymentMethod === 'Bank';

module.exports = { loadCompanyOptions, numericEmployeeCodeAllowed, paymentMethodOf, bankDetailsRequired, isBankPayslip, PAYMENT_METHODS };
