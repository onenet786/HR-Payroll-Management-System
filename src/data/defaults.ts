/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  Branch, Company, Department, Designation, Employee,
  AttendanceLog, LeaveRequest, StatutoryConfig, TaxSlab, Payslip,
  Role, UserAccount, Holiday, LoanAdvance, SalaryRevision,
  PerformanceReview, CompanyAsset, JobPosting, JobApplication,
  GratuitySettlement, AppNotification, PayrollAdjustment, AttendanceRegisterRow, CompanyOptions
} from '../types';
import { paymentMethodOf, splitPackage } from './companyRules';
import { countScheduledWorkingDays, holidayDatesForYear } from './attendanceRules';
import { localDateStr } from './localDate';
import { loanInstallmentsForPeriod, type PayslipLoanDeduction } from './loanRecovery';
import { registerPayrollSummary } from './attendancePeriod';
import { establishmentRule, socialSecurityContribution } from './provincialCompliance';
import { attendancePolicyOf, lateFineForLateDays, policyShift } from './attendancePolicy';
import { effectiveShiftForDate } from './attendanceRules';
import { DEDICATED_LINE_TYPES, isDeductionType } from './payrollComponents';
import type { WageType } from '../types';
import { resolveWageBasis } from './masterData';

// Official FBR Income Tax Slabs for Salaried Individuals (Annual)
// Enacted under Finance Act, 2024 / First Schedule, Part I, Division I, Clause (2) of the Income Tax Ordinance, 2001
/**
 * Slab rates are whole percentages (5 = 5%). Earlier screens told users to type 0.05 for 5%; no FBR salary slab has a
 * rate between 0% and 1%, so such fractions are read as percentages instead of producing tax 100 times too low.
 */
export function slabRatePercent(rate: number): number {
  return rate > 0 && rate < 1 ? rate * 100 : rate;
}

export const DEFAULT_TAX_SLABS: TaxSlab[] = [
  { id: 'fbr-slab-1', minIncome: 0, maxIncome: 600000, baseTax: 0, percentage: 0 },
  { id: 'fbr-slab-2', minIncome: 600000, maxIncome: 1200000, baseTax: 0, percentage: 1 },
  { id: 'fbr-slab-3', minIncome: 1200000, maxIncome: 2200000, baseTax: 6000, percentage: 11 },
  { id: 'fbr-slab-4', minIncome: 2200000, maxIncome: 3200000, baseTax: 116000, percentage: 20 },
  { id: 'fbr-slab-5', minIncome: 3200000, maxIncome: 4100000, baseTax: 316000, percentage: 25 },
  { id: 'fbr-slab-6', minIncome: 4100000, maxIncome: 5600000, baseTax: 541000, percentage: 29 },
  { id: 'fbr-slab-7', minIncome: 5600000, maxIncome: 7000000, baseTax: 976000, percentage: 32 },
  { id: 'fbr-slab-8', minIncome: 7000000, maxIncome: 999999999, baseTax: 1424000, percentage: 35 }
];

// Default Pakistan Statutory Config
export const DEFAULT_STATUTORY_CONFIG: StatutoryConfig = {
  id: 'stat-pk-2026-27',
  minimumWage: 37000, // PKR per month as of recent notices
  eobiEmployerRate: 5, // 5% of minimum wage (PKR 1,850)
  eobiEmployeeRate: 1, // 1% of minimum wage (PKR 370)
  pessiEmployerRate: 6, // 6% of basic salary (or capped wage)
  gratuityRateDaysPerYear: 30, // 30 days basic pay per year on final settlement
  providentFundMaxEmployeeContribution: 10,
  updatedAt: '2026-07-01',
  effectiveFrom: '2026-07-01',
  taxYear: '2027',
  socialSecurityWageCeiling: 40000,
  provincialSocialSecurityRates: {
    Punjab: 6,
    Sindh: 6,
    KPK: 6,
    Balochistan: 6,
    ICT: 6
  },
  provincialMinimumWages: { Punjab: 37000, Sindh: 37000, KPK: 37000, Balochistan: 37000, ICT: 37000 },
  provincialSocialSecuritySchemes: { Punjab: 'PESSI', Sindh: 'SESSI', KPK: 'KP ESSI', Balochistan: 'BESSI', ICT: 'Federal / ICT' },
  statutoryPolicyVersion: 'PK-TY2027-2026-07-01',
  overtimeMultiplier: 2,
  dailyWagerOvertimeMultiplier: 2,
  medicalAllowanceExemptPercentOfBasic: 10,
  surchargeRatePercent: 0,
  surchargeThresholdAnnual: 10000000,
  socialSecurityEligibility: 'Capped wage for all',
  settlementDailyRateDivisor: 30,
  gratuityMinimumServiceYears: 1,
  gratuityCountPartYearOverSixMonths: false,
  gratuityResignationUnderFiveYearsPercent: 100,
  annualLeaveDaysPerYear: 14,
  maxLeaveEncashDays: 30,
  absenceDeductionBasis: 'Calendar Days',
  standardMonthlyHours: 208
};

// Default Organization Seeding
export const DEFAULT_COMPANIES: Company[] = [
  {
    id: 'c1',
    name: 'OneNet Solutions Pk.',
    legalName: 'OneNet Solutions Pk.',
    industry: 'Trading & Services',
    taxRegistrationNumber: 'NTN-4567891-2',
    eobiRegistrationNumber: 'EOBI- Karachi-987654',
    socialSecurityRegion: 'SESSI-Sindh'
  }
];

export const DEFAULT_BRANCHES: Branch[] = [
  {
    id: 'b1',
    companyId: 'c1',
    name: 'Karachi HQ Office',
    city: 'Karachi',
    province: 'Sindh',
    address: 'Clifton Block 5, Marine Drive, Karachi, Pakistan'
  },
  {
    id: 'b2',
    companyId: 'c1',
    name: 'Lahore Distribution Hub',
    city: 'Lahore',
    province: 'Punjab',
    address: 'Multan Road Industrial Area, Lahore, Pakistan'
  }
];

export const DEFAULT_DEPARTMENTS: Department[] = [
  { id: 'd1', branchId: 'b1', name: 'Information Technology', code: 'IT' },
  { id: 'd2', branchId: 'b1', name: 'Human Resources', code: 'HR' },
  { id: 'd3', branchId: 'b2', name: 'Warehouse & Logistics', code: 'WLOG' },
  { id: 'd4', branchId: 'b2', name: 'Finance & Accounts', code: 'FIN' }
];

export const DEFAULT_DESIGNATIONS: Designation[] = [
  { id: 'ds1', departmentId: 'd1', title: 'Senior Software Engineer', grade: 'A1' },
  { id: 'ds2', departmentId: 'd2', title: 'HR Manager', grade: 'M2' },
  { id: 'ds3', departmentId: 'd4', title: 'Senior Accountant', grade: 'A2' },
  { id: 'ds4', departmentId: 'd3', title: 'Logistics Supervisor', grade: 'S1' },
  { id: 'ds5', departmentId: 'd3', title: 'Dispatch Associate', grade: 'W1' }
];

// Sample Employees
export const DEFAULT_EMPLOYEES: Employee[] = [
  {
    id: 'emp1',
    companyId: 'c1',
    branchId: 'b1',
    departmentId: 'd1',
    designationId: 'ds1',
    employeeCode: 'IND-KHI-001',
    fullName: 'Ali Raza Khan',
    email: 'ali.raza@induslog.com',
    contactNumber: '+923001234567',
    cnic: '42101-1234567-3',
    gender: 'Male',
    dateOfBirth: '1992-04-12',
    dateOfJoining: '2021-02-01',
    status: 'Active',
    wageType: 'Salaried',
    basicSalary: 180000,
    providentFundOptIn: true,
    providentFundRate: 5.0, // 5% PF
    gratuityOptIn: true,
    bankName: 'Habib Bank Limited (HBL)',
    bankBranchName: 'Clifton Branch, Karachi',
    bankAccountNumber: '12345678901234',
    iban: 'PK42HABB0012345678901234',
    eobiNumber: '1090123456',
    socialSecurityNumber: 'SS-42-998877',
    pictureUrl: '',
    isZoneInCharge: true,
    zone: 'East Zone',
    ucTown: 'UC-2 Clifton Town',
    eobiEnabled: true,
    fbrEnabled: true
  },
  {
    id: 'emp2',
    companyId: 'c1',
    branchId: 'b1',
    departmentId: 'd2',
    designationId: 'ds2',
    employeeCode: 'IND-KHI-002',
    fullName: 'Sara Ahmed',
    email: 'sara.ahmed@induslog.com',
    contactNumber: '+923217654321',
    cnic: '42201-9876543-2',
    gender: 'Female',
    dateOfBirth: '1989-08-25',
    dateOfJoining: '2019-11-15',
    status: 'Active',
    wageType: 'Salaried',
    basicSalary: 230000,
    providentFundOptIn: true,
    providentFundRate: 8.33, // 1 month salary per year PF
    gratuityOptIn: true,
    bankName: 'Meezan Bank Limited',
    bankBranchName: 'DHA Phase 6, Karachi',
    bankAccountNumber: '99021234567',
    iban: 'PK12MEZN0099021234567',
    eobiNumber: '1090123499',
    socialSecurityNumber: 'SS-42-991122',
    pictureUrl: '',
    isZoneInCharge: false,
    zoneInChargeName: 'Ali Raza Khan',
    zone: 'East Zone',
    ucTown: 'UC-2 Clifton Town',
    eobiEnabled: true,
    fbrEnabled: true
  },
  {
    id: 'emp3',
    companyId: 'c1',
    branchId: 'b2',
    departmentId: 'd4',
    designationId: 'ds3',
    employeeCode: 'IND-LHR-003',
    fullName: 'Muhammad Usman',
    email: 'usman.m@induslog.com',
    contactNumber: '+923333112233',
    cnic: '35202-1234561-1',
    gender: 'Male',
    dateOfBirth: '1991-01-05',
    dateOfJoining: '2023-05-10',
    status: 'Active',
    wageType: 'Salaried',
    basicSalary: 120000,
    providentFundOptIn: true,
    providentFundRate: 5.0,
    gratuityOptIn: false,
    bankName: 'Bank Alfalah',
    bankBranchName: 'Gulberg Branch, Lahore',
    bankAccountNumber: '4455889901',
    iban: 'PK52ALFH004455889901',
    eobiNumber: '3590558899',
    socialSecurityNumber: 'SS-35-123456',
    pictureUrl: '',
    isZoneInCharge: true,
    zone: 'West Zone',
    ucTown: 'UC-9 Gulberg Town',
    eobiEnabled: true,
    fbrEnabled: false // testing FBR disabled
  },
  {
    id: 'emp4',
    companyId: 'c1',
    branchId: 'b2',
    departmentId: 'd3',
    designationId: 'ds4',
    employeeCode: 'IND-LHR-004',
    fullName: 'Tariq Mahmood',
    email: 'tariq.m@induslog.com',
    contactNumber: '+923129988776',
    cnic: '35103-5143219-5',
    gender: 'Male',
    dateOfBirth: '1985-06-15',
    dateOfJoining: '2018-01-20',
    status: 'Active',
    wageType: 'Salaried',
    basicSalary: 65000,
    providentFundOptIn: false,
    providentFundRate: 0,
    gratuityOptIn: true,
    bankName: 'National Bank of Pakistan (NBP)',
    bankBranchName: 'Multan Road Main Branch, Lahore',
    bankAccountNumber: '9876123456',
    iban: 'PK86NBPA009876123456',
    eobiNumber: '3590443322',
    socialSecurityNumber: 'SS-35-987654',
    pictureUrl: '',
    isZoneInCharge: false,
    zoneInChargeName: 'Muhammad Usman',
    zone: 'West Zone',
    ucTown: 'UC-9 Gulberg Town',
    houseRentAllowance: 20000,
    conveyanceAllowance: 6500,
    medicalAllowance: 6500,
    otherAllowances: 2000,
    eobiEnabled: false, // testing EOBI disabled
    fbrEnabled: true
  },
  {
    id: 'emp5',
    companyId: 'c1',
    branchId: 'b2',
    departmentId: 'd3',
    designationId: 'ds5',
    employeeCode: 'IND-LHR-WS01',
    fullName: 'Kamran Bashir',
    email: 'kamran.dispatch@induslog.com',
    contactNumber: '+923454455667',
    cnic: '35201-9988221-7',
    gender: 'Male',
    dateOfBirth: '1995-12-01',
    dateOfJoining: '2022-09-01',
    status: 'Active',
    wageType: 'Daily Wager',
    basicSalary: 1600, // PKR 1,600 Daily Wage Rate
    providentFundOptIn: false,
    providentFundRate: 0,
    gratuityOptIn: false,
    bankName: 'JazzCash Mobile Wallet',
    bankBranchName: 'Digital Branch',
    bankAccountNumber: '03454455667',
    iban: 'PK24JAZZ03454455667',
    eobiNumber: '',
    socialSecurityNumber: '',
    pictureUrl: '',
    isZoneInCharge: false,
    zoneInChargeName: 'Muhammad Usman',
    zone: 'West Zone',
    ucTown: 'UC-12 Town-C',
    eobiEnabled: true,
    fbrEnabled: true
  },
  {
    id: 'emp6',
    companyId: 'c1',
    branchId: 'b1',
    departmentId: 'd1',
    designationId: 'ds1',
    employeeCode: 'ONENET-IT-00002',
    fullName: 'Aqeel Ur Rehman',
    email: 'aaqueel@gmail.com',
    contactNumber: '+923001234567',
    cnic: '35201-1599874-1',
    gender: 'Male',
    dateOfBirth: '1990-05-15',
    dateOfJoining: '2026-06-01',
    status: 'Active',
    wageType: 'Salaried',
    basicSalary: 180000,
    providentFundOptIn: true,
    providentFundRate: 5.0,
    gratuityOptIn: true,
    bankName: 'Askari Bank',
    bankBranchName: 'Main Branch, Karachi',
    bankAccountNumber: '12345678901234',
    iban: 'PK42ASCB0012345678901234',
    eobiNumber: '1090123000',
    socialSecurityNumber: 'SS-42-000111',
    pictureUrl: '',
    isZoneInCharge: false,
    zoneInChargeName: 'Ali Raza Khan',
    zone: 'East Zone',
    ucTown: 'UC-2 Clifton Town',
    eobiEnabled: true,
    fbrEnabled: true
  }
];

// Sample Leave Requests
export const DEFAULT_LEAVE_REQUESTS: LeaveRequest[] = [
  {
    id: 'lv1',
    employeeId: 'emp1',
    leaveType: 'Casual',
    startDate: '2026-06-10',
    endDate: '2026-06-11',
    totalDays: 2,
    reason: 'Family event in Hyderabad',
    status: 'Approved',
    appliedOn: '2026-06-05',
    approvedBy: 'Sara Ahmed',
    approvedOn: '2026-06-06'
  },
  {
    id: 'lv2',
    employeeId: 'emp3',
    leaveType: 'Sick',
    startDate: '2026-06-15',
    endDate: '2026-06-15',
    totalDays: 1,
    reason: 'Suffering from flu and high fever',
    status: 'Approved',
    appliedOn: '2026-06-15',
    approvedBy: 'Sara Ahmed',
    approvedOn: '2026-06-15'
  },
  {
    id: 'lv3',
    employeeId: 'emp4',
    leaveType: 'Annual',
    startDate: '2026-06-25',
    endDate: '2026-06-28',
    totalDays: 4,
    reason: 'Home renovation work',
    status: 'Pending',
    appliedOn: '2026-06-16'
  },
  {
    id: 'lv4',
    employeeId: 'emp6',
    leaveType: 'Annual',
    startDate: '2026-06-22',
    endDate: '2026-06-30',
    totalDays: 9,
    reason: 'Annaual Leaves',
    status: 'Approved',
    appliedOn: '2026-06-18',
    approvedBy: 'Sara Ahmed',
    approvedOn: '2026-06-18'
  }
];

// Sample Month Attendance Logs for June 2026 (partial sample, let's create a builder or standard)
export const DEFAULT_ATTENDANCES: AttendanceLog[] = [
  // Emp1
  { id: 'att1', employeeId: 'emp1', date: '2026-06-01', punchIn: '08:55:12', punchOut: '18:02:45', method: 'Biometric', status: 'Present', overtimeMinutes: 0 },
  { id: 'att2', employeeId: 'emp1', date: '2026-06-02', punchIn: '09:12:00', punchOut: '18:00:00', method: 'Biometric', status: 'Present', overtimeMinutes: 0 }, // past grace minutes? grace is 15 so till 9:15 is ok
  { id: 'att3', employeeId: 'emp1', date: '2026-06-03', punchIn: '08:48:30', punchOut: '19:15:00', method: 'Biometric', status: 'Present', overtimeMinutes: 75 }, // OT
  { id: 'att4', employeeId: 'emp1', date: '2026-06-04', punchIn: '09:25:00', punchOut: '18:01:00', method: 'Mobile GPS', status: 'Late', overtimeMinutes: 0 }, // Late
  { id: 'att5', employeeId: 'emp1', date: '2026-06-05', punchIn: '08:59:00', punchOut: '18:00:00', method: 'Biometric', status: 'Present', overtimeMinutes: 0 },
  
  // Emp2 (Sara)
  { id: 'att6', employeeId: 'emp2', date: '2026-06-01', punchIn: '08:45:00', punchOut: '18:15:00', method: 'Web Punch', status: 'Present', overtimeMinutes: 15 },
  { id: 'att7', employeeId: 'emp2', date: '2026-06-02', punchIn: '08:52:00', punchOut: '18:00:00', method: 'Web Punch', status: 'Present', overtimeMinutes: 0 },
  { id: 'att8', employeeId: 'emp2', date: '2026-06-03', punchIn: '09:05:00', punchOut: '18:00:00', method: 'Web Punch', status: 'Present', overtimeMinutes: 0 },
  
  // Emp3 (Usman)
  { id: 'att9', employeeId: 'emp3', date: '2026-06-01', punchIn: '09:02:00', punchOut: '18:00:00', method: 'Biometric', status: 'Present', overtimeMinutes: 0 },
  { id: 'att10', employeeId: 'emp3', date: '2026-06-02', punchIn: '09:35:00', punchOut: '14:00:00', method: 'Biometric', status: 'Half Day', overtimeMinutes: 0 }, // Mid day checkout
  
  // Emp5 (Kamran - Daily wage)
  { id: 'att11', employeeId: 'emp5', date: '2026-06-01', punchIn: '08:50:00', punchOut: '17:00:00', method: 'RFID', status: 'Present', overtimeMinutes: 0 },
  { id: 'att12', employeeId: 'emp5', date: '2026-06-02', punchIn: '08:55:00', punchOut: '17:00:00', method: 'RFID', status: 'Present', overtimeMinutes: 0 },
  { id: 'att13', employeeId: 'emp5', date: '2026-06-03', punchIn: '08:52:00', punchOut: '20:00:00', method: 'RFID', status: 'Present', overtimeMinutes: 180 }, // Overtime for daily wagers config
];

// Helper to calculate realistic Pakistan income tax (FBR annualised salaried individuals)
export function calculateAnnualTax(annualTaxableIncome: number, slabs: TaxSlab[]): number {
  if (!annualTaxableIncome || annualTaxableIncome <= 600000) return 0;
  const effectiveSlabs = Array.isArray(slabs) && slabs.length > 0 ? slabs : DEFAULT_TAX_SLABS;
  
  // Find matching slab
  const matchingSlab = effectiveSlabs.find(
    s => s && typeof s.minIncome === 'number' && annualTaxableIncome > s.minIncome && annualTaxableIncome <= (s.maxIncome ?? Infinity)
  ) || effectiveSlabs.find(
    s => s && typeof s.minIncome === 'number' && annualTaxableIncome >= s.minIncome && annualTaxableIncome < (s.maxIncome ?? Infinity)
  );
  
  let baseCalculatedTax = 0;
  if (!matchingSlab) {
    // If somehow not found, go to highest
    const highest = effectiveSlabs[effectiveSlabs.length - 1] || DEFAULT_TAX_SLABS[DEFAULT_TAX_SLABS.length - 1];
    const excess = annualTaxableIncome - (highest?.minIncome ?? 4100000);
    baseCalculatedTax = (highest?.baseTax ?? 700000) + (excess * slabRatePercent(highest?.percentage ?? 35)) / 100;
  } else {
    const excess = annualTaxableIncome - (matchingSlab.minIncome ?? 0);
    baseCalculatedTax = (matchingSlab.baseTax ?? 0) + (excess * slabRatePercent(matchingSlab.percentage ?? 0)) / 100;
  }

  // Slab tax only. The s.4AB high-income surcharge changes by tax year, so it is applied once, from the
  // approved statutory configuration, in annualTaxLiability (never hard-coded here).
  return Math.round(baseCalculatedTax);
}

/** Annual liability including the high-income surcharge (s.4AB) when configured for the tax year. */
export function annualTaxLiability(annualTaxableIncome: number, slabs: TaxSlab[], config?: Pick<StatutoryConfig, 'surchargeRatePercent' | 'surchargeThresholdAnnual'>) {
  const tax = calculateAnnualTax(annualTaxableIncome, slabs);
  const rate = Math.max(0, config?.surchargeRatePercent || 0);
  const surcharge = rate && annualTaxableIncome > (config?.surchargeThresholdAnnual ?? Number.POSITIVE_INFINITY) ? tax * rate / 100 : 0;
  return { tax: tax + surcharge, surcharge };
}

export function pakistanTaxYearForPeriod(month: number, year: number): string {
  return String(month >= 7 ? year + 1 : year);
}

export function calculateReconciledMonthlyTax(
  employee: Employee,
  grossSalary: number,
  month: number,
  year: number,
  slabs: TaxSlab[],
  historicalPayslips: Payslip[] = [],
  config?: Pick<StatutoryConfig, 'surchargeRatePercent' | 'surchargeThresholdAnnual'>,
  /** Taxable pay of this period that does not repeat (bonus, commission, arrears, one-off allowances). */
  oneOffTaxableIncome = 0
) {
  // `grossSalary` is the recurring taxable pay; only it is projected over the rest of the tax year.
  const oneOff = Number.isFinite(oneOffTaxableIncome) ? oneOffTaxableIncome : 0;
  const taxYear = pakistanTaxYearForPeriod(month, year);
  const taxYearStartYear = Number(taxYear) - 1;
  const taxYearStart = `${taxYearStartYear}-07-01`;
  const periodStart = `${year}-${String(month).padStart(2, '0')}-01`;
  const previous = historicalPayslips.filter(item => item.employeeId === employee.id
    && item.periodMonth && item.periodYear
    && `${item.periodYear}-${String(item.periodMonth).padStart(2, '0')}-01` >= taxYearStart
    && `${item.periodYear}-${String(item.periodMonth).padStart(2, '0')}-01` < periodStart);
  const priorEmployerIncome = Math.max(0, employee.priorEmployerTaxableIncome || 0);
  const priorEmployerTax = Math.max(0, employee.priorEmployerTaxDeducted || 0);
  // Earlier months contribute what was actually taxable (after exemptions, including perquisites), not cash gross.
  const currentEmployerIncomeBefore = previous.reduce((sum, item) => sum + (item.taxableIncomeThisPeriod ?? item.grossSalary), 0);
  // Manual tax adjustments were withheld and deposited too, so they count as tax already deducted.
  const currentEmployerTaxBefore = previous.reduce((sum, item) => sum + item.incomeTaxDeduction + (item.manualTaxAdjustment || 0), 0);
  const remainingPeriods = month >= 7 ? 19 - month : 7 - month;
  const recurringProjection = priorEmployerIncome + currentEmployerIncomeBefore + grossSalary * remainingPeriods;
  const projectedAnnualTaxableIncome = recurringProjection + oneOff;
  const liability = annualTaxLiability(projectedAnnualTaxableIncome, slabs, config);
  const projectedAnnualTaxLiability = liability.tax;
  const taxDeductedBeforeCurrentPeriod = priorEmployerTax + currentEmployerTaxBefore;
  // Recurring pay spreads its tax over the remaining months; a one-off item is taxed once, in the month it is
  // paid, at the marginal rate (the extra annual liability it creates).
  const recurringLiability = oneOff ? annualTaxLiability(recurringProjection, slabs, config).tax : projectedAnnualTaxLiability;
  const oneOffTax = Math.max(0, projectedAnnualTaxLiability - recurringLiability);
  const incomeTaxDeduction = Math.max(0, Math.round((recurringLiability - taxDeductedBeforeCurrentPeriod) / remainingPeriods + oneOffTax));
  return {
    taxYear,
    taxableIncomeYtd: priorEmployerIncome + currentEmployerIncomeBefore + grossSalary + oneOff,
    taxDeductedBeforeCurrentPeriod,
    projectedAnnualTaxableIncome,
    projectedAnnualTaxLiability,
    surchargeAnnual: Math.round(liability.surcharge),
    incomeTaxDeduction,
  };
}

/**
 * Reverse calculate Gross Contract Salary from target Net Take-Home pay
 * accounting for progressive FBR income tax and statutory EOBI employee deduction.
 */
export function calculateGrossFromTakeHome(
  targetNet: number,
  slabs: TaxSlab[] = DEFAULT_TAX_SLABS,
  minimumWage = 37000,
  eobiEmployeeRate = 1
): { gross: number; monthlyTax: number; eobi: number; net: number } {
  if (!targetNet || targetNet <= 0) return { gross: 0, monthlyTax: 0, eobi: 0, net: 0 };
  const eobi = Math.round(minimumWage * (eobiEmployeeRate / 100));

  let low = targetNet;
  let high = targetNet * 2 + 50000;
  let bestGross = targetNet;

  for (let i = 0; i < 40; i++) {
    const mid = (low + high) / 2;
    const annualTax = calculateAnnualTax(mid * 12, slabs);
    const mTax = annualTax / 12;
    const computedNet = mid - mTax - eobi;

    if (Math.abs(computedNet - targetNet) < 0.5) {
      bestGross = Math.round(mid);
      break;
    }
    if (computedNet < targetNet) {
      low = mid;
    } else {
      high = mid;
      bestGross = Math.round(mid);
    }
  }

  const annualTax = calculateAnnualTax(bestGross * 12, slabs);
  const monthlyTax = Math.round(annualTax / 12);
  const net = bestGross - monthlyTax - eobi;
  return { gross: bestGross, monthlyTax, eobi, net };
}

/**
 * Segregate salary package according to standard Pakistan FBR / market practices:
 * - Basic Wage: 50%
 * - House Rent Allowance: 30% (standard 45% of basic / 30% of gross)
 * - Conveyance Allowance: 10%
 * - Medical Allowance: 10% (FBR Clause 139 exempts medical allowance up to 10% of basic)
 */
export function calculateFbrSalarySplit(
  amount: number,
  isTakeHome: boolean,
  slabs: TaxSlab[] = DEFAULT_TAX_SLABS,
  minimumWage = 37000,
  /** Company options: medical as % of basic (Company Options). A take-home target keeps its gross, so there
   *  house rent and conveyance always share what is left. */
  options: CompanyOptions = {}
) {
  if (!amount || amount <= 0) {
    return {
      targetAmount: 0,
      isTakeHome,
      grossSalary: 0,
      basicWage: 0,
      houseRentAllowance: 0,
      conveyanceAllowance: 0,
      medicalAllowance: 0,
      otherAllowances: 0,
      monthlyTax: 0,
      eobiDeduction: 0,
      netTakeHome: 0,
    };
  }

  let gross = amount;
  let monthlyTax = 0;
  let eobiDeduction = Math.round(minimumWage * 0.01);

  if (isTakeHome) {
    const rev = calculateGrossFromTakeHome(amount, slabs, minimumWage);
    gross = rev.gross;
    monthlyTax = rev.monthlyTax;
    eobiDeduction = rev.eobi;
  } else {
    monthlyTax = Math.round(calculateAnnualTax(gross * 12, slabs) / 12);
  }

  const parts = splitPackage(gross, isTakeHome ? { ...options, medicalKeepOtherAllowances: false } : options);
  const basicWage = Math.round(parts.basic);
  const houseRentAllowance = Math.round(parts.houseRent);
  const conveyanceAllowance = Math.round(parts.conveyance);
  const medicalAllowance = Math.round(parts.medical);
  const packageTotal = basicWage + houseRentAllowance + conveyanceAllowance + medicalAllowance;
  // Medical on top of unchanged house rent and conveyance makes the package larger than the amount entered.
  if (!isTakeHome && Math.abs(packageTotal - gross) > 1) {
    gross = packageTotal;
    monthlyTax = Math.round(calculateAnnualTax(gross * 12, slabs) / 12);
  }
  const netTakeHome = gross - monthlyTax - eobiDeduction;

  return {
    targetAmount: amount,
    isTakeHome,
    grossSalary: gross,
    basicWage,
    houseRentAllowance,
    conveyanceAllowance,
    medicalAllowance,
    otherAllowances: 0,
    monthlyTax,
    eobiDeduction,
    netTakeHome,
  };
}

/**
 * Fixed monthly package of a salaried employee: basic plus the fixed allowances on the record. Without custom
 * allowances basicSalary is the whole package (split 50/30/10/10 on the payslip).
 */
export function fixedMonthlyPackage(employee: Pick<Employee, 'basicSalary' | 'houseRentAllowance' | 'conveyanceAllowance' | 'medicalAllowance' | 'otherAllowances'>): number {
  const custom = [employee.houseRentAllowance, employee.conveyanceAllowance, employee.medicalAllowance, employee.otherAllowances].some(value => value !== undefined);
  return (employee.basicSalary || 0) + (custom
    ? (employee.houseRentAllowance ?? 0) + (employee.conveyanceAllowance ?? 0) + (employee.medicalAllowance ?? 0) + (employee.otherAllowances ?? 0) : 0);
}

// Function to calculate exact Pakistan Statutory & gross-to-net payslip details
export function computePayslipDetails(
  employee: Employee,
  month: number,
  year: number,
  attendances: AttendanceLog[],
  leaves: LeaveRequest[],
  statConfigs: StatutoryConfig,
  taxSlabs: TaxSlab[],
  departments: Department[],
  designations: Designation[],
  branches: Branch[],
  loanAdvances: LoanAdvance[] = [],
  wageTypes: WageType[] = [],
  holidays: Holiday[] = [],
  historicalPayslips: Payslip[] = [],
  payrollAdjustments: PayrollAdjustment[] = [],
  registerRows?: AttendanceRegisterRow[]
): Payslip & { loanDeductions: PayslipLoanDeduction[] } {
  
  // Basic wage context
  const isDailyWager = resolveWageBasis(employee, wageTypes) === 'Daily';
  
  // Determine date boundaries
  const totalDaysInMonth = new Date(year, month, 0).getDate();
  const periodStart = `${year}-${String(month).padStart(2, '0')}-01`;
  const periodEnd = `${year}-${String(month).padStart(2, '0')}-${String(totalDaysInMonth).padStart(2, '0')}`;
  const branch = branches.find(b => b.id === employee.branchId);
  const siteRule = establishmentRule(statConfigs, branch?.establishmentType);

  const absenceDeductionBasis = statConfigs.absenceDeductionBasis || 'Calendar Days';
  // Under a working-day basis a weekly off or a holiday inside a leave is not a day of leave (and never unpaid).
  const offDaysBeforeLeave = absenceDeductionBasis === 'Scheduled Working Days';
  const rosterDays = new Set(employee.shift?.workingDays?.length ? employee.shift.workingDays : [1, 2, 3, 4, 5, 6]);
  const holidayDates = holidayDatesForYear(holidays, year);
  const isOffDay = (date: string) => !rosterDays.has(new Date(`${date}T00:00:00`).getDay()) || holidayDates.has(date);
  const overlapDays = (startDate: string, endDate: string): number => {
    const start = new Date(`${startDate > periodStart ? startDate : periodStart}T00:00:00`);
    const end = new Date(`${endDate < periodEnd ? endDate : periodEnd}T00:00:00`);
    if (end < start) return 0;
    if (!offDaysBeforeLeave) return Math.floor((end.getTime() - start.getTime()) / 86400000) + 1;
    let days = 0;
    for (const day = new Date(start); day <= end; day.setDate(day.getDate() + 1)) {
      if (!isOffDay(localDateStr(day))) days += 1;
    }
    return days;
  };
  
  // Count relevant days
  const empAtts = attendances.filter(
    a => a.employeeId === employee.id && a.date.startsWith(`${year}-${String(month).padStart(2, '0')}`)
  );
  
  // A certified register is authoritative: it carries rostered absences (days with no punch),
  // weekly offs, holidays and pre-joining days that raw attendance logs cannot express.
  const register = registerRows?.some(row => row.employeeId === employee.id) ? registerPayrollSummary(registerRows, employee.id) : undefined;
  const presentDays = register ? register.presentDays : empAtts.filter(a => a.status === 'Present' || a.status === 'Late').length;
  const halfDays = register ? register.halfDays : empAtts.filter(a => a.status === 'Half Day').length;
  const absentAttendanceDates = empAtts.filter(a => a.status === 'Absent').map(a => a.date);
  const leaveDays = register ? register.paidLeaveDays : empAtts.filter(a => a.status === 'On Leave').length;
  const notJoinedDays = register?.notJoinedDays || 0;
  
  // Overtime minutes
  const totalOtMinutes = empAtts.reduce((sum, a) => sum + (a.overtimeMinutes || 0), 0);
  const overtimeHours = Number((totalOtMinutes / 60).toFixed(2));
  
  // Unpaid leaves count
  // Filter approved leaves for this month
  const empLeaves = leaves.filter(
    l => l.employeeId === employee.id && 
         l.status === 'Approved' &&
         l.startDate <= periodEnd && l.endDate >= periodStart
  );
  
  // Registers locked before weekly offs took precedence over leave may still show leave on an off day.
  const registerLeaveDays = (status: 'Paid Leave' | 'Unpaid Leave', summaryDays: number) => offDaysBeforeLeave
    ? registerRows!.filter(row => row.employeeId === employee.id && row.status === status && !isOffDay(row.date)).length
    : summaryDays;
  const unpaidLeaveDays = register ? registerLeaveDays('Unpaid Leave', register.unpaidLeaveDays) : empLeaves
    .filter(l => l.leaveType === 'Unpaid')
    .reduce((sum, l) => sum + overlapDays(l.startDate, l.endDate), 0);
  const explicitAbsentDays = register ? register.absentDays : absentAttendanceDates.filter(date =>
    !empLeaves.some(l => l.leaveType === 'Unpaid' && l.startDate <= date && l.endDate >= date)
  ).length;
  const paidLeaveDays = register ? registerLeaveDays('Paid Leave', register.paidLeaveDays) : empLeaves
    .filter(l => l.leaveType !== 'Unpaid')
    .reduce((sum, l) => sum + overlapDays(l.startDate, l.endDate), 0);
  const absentDays = explicitAbsentDays + unpaidLeaveDays;
  const scheduledWorkingDays = countScheduledWorkingDays(year, month, employee.shift, holidays);

  // Company attendance policy: escalating late fines, absences costing more than a day, early-coming reward.
  // A day turned into leave carries no fine or reward because it is no longer a "Late" or worked day.
  const policy = attendancePolicyOf(statConfigs);
  const absentDeductionDays = policy.absentDeductionDays ?? 1;
  const chargeableAbsentDays = explicitAbsentDays * absentDeductionDays + unpaidLeaveDays;
  const lateDays = register ? registerRows!.filter(row => row.employeeId === employee.id && row.status === 'Late').length : empAtts.filter(a => a.status === 'Late').length;
  const lateFineDeduction = lateFineForLateDays(policy.lateFineBands, lateDays);
  const earlyRewardPerDay = Math.max(0, policy.earlyComingRewardPerDay || 0);
  const earlyShift = policyShift(employee.shift, branch, policy);
  const earlyDays = earlyRewardPerDay > 0 ? empAtts.filter(a => {
    if (!a.punchIn || !['Present', 'Late', 'Half Day'].includes(a.status)) return false;
    const dayShift = effectiveShiftForDate(earlyShift, a.date);
    const [hours, minutes] = (dayShift?.startTime || '09:00').split(':').map(Number);
    const [inHours, inMinutes] = a.punchIn.split(':').map(Number);
    return inHours * 60 + inMinutes <= hours * 60 + minutes - (policy.earlyComingMinutes || 0);
  }).length : 0;
  const earlyComingReward = Math.round(earlyDays * earlyRewardPerDay);
  
  // Allowances calculation: For salaried employees, Basic Wage is usually configured as 100% and broken into:
  // Base Wage = 50%
  // House Rent = 30%
  // Conveyance = 10%
  // Medical = 10%
  let baseContractSalary = employee.basicSalary;
  
  let basicEarnings = 0;
  let houseRentAllowance = 0;
  let conveyanceAllowance = 0;
  let medicalAllowance = 0;
  let otherAllowances = 0;
  let hourlyRate = 0;
  let overtimePay = 0;
  let unpaidLeaveDeduction = 0;
  
  if (isDailyWager) {
    // Daily wager gets paid for actual days present + (half days * 0.5)
    const effectiveDaysPaid = presentDays + (halfDays * 0.5) + paidLeaveDays;
    basicEarnings = effectiveDaysPaid * baseContractSalary;
    
    // Hourly rate derived from 8-hour shift structure
    hourlyRate = baseContractSalary / 8;
    overtimePay = overtimeHours * hourlyRate * (siteRule.overtimeMultiplier ?? statConfigs.dailyWagerOvertimeMultiplier ?? statConfigs.overtimeMultiplier ?? 2);
  } else {
    // Check if custom allowances are set on employee record
    const hasCustomAllowances = 
      employee.houseRentAllowance !== undefined || 
      employee.conveyanceAllowance !== undefined || 
      employee.medicalAllowance !== undefined || 
      employee.otherAllowances !== undefined;

    let basicComponent = baseContractSalary;
    if (hasCustomAllowances) {
      // Use custom allowance values
      houseRentAllowance = employee.houseRentAllowance ?? 0;
      conveyanceAllowance = employee.conveyanceAllowance ?? 0;
      medicalAllowance = employee.medicalAllowance ?? 0;
      otherAllowances = employee.otherAllowances ?? 0;
      basicComponent = baseContractSalary;
    } else {
      // Fallback to the standard 50/30/10/10 split, or the company's medical rule (Company Options).
      const parts = splitPackage(baseContractSalary, statConfigs.companyOptions);
      basicComponent = parts.basic;
      houseRentAllowance = parts.houseRent;
      conveyanceAllowance = parts.conveyance;
      medicalAllowance = parts.medical;
    }
    
    // The per-day basis is organizational policy, so it comes from the statutory configuration.
    // Pre-joining days are prorated on calendar days; under a working-day basis only absences and
    // unpaid leave on rostered days are deducted, which the register already guarantees.
    // The whole fixed monthly package (basic plus fixed allowances) is earned per paid day, so absences and days
    // before joining / after leaving reduce allowances too. Under the default split the package is basicSalary.
    const deductionDivisor = absenceDeductionBasis === 'Scheduled Working Days' ? Math.max(1, scheduledWorkingDays)
      : absenceDeductionBasis === 'Fixed 30 Days' ? 30 : totalDaysInMonth;
    const monthlyPackage = basicComponent + houseRentAllowance + conveyanceAllowance + medicalAllowance + otherAllowances;
    unpaidLeaveDeduction = Math.min(monthlyPackage,
      chargeableAbsentDays * (monthlyPackage / deductionDivisor) + notJoinedDays * (monthlyPackage / totalDaysInMonth));
    
    // Base basic earnings
    basicEarnings = basicComponent;
    
    // Calculate overtime base (basic component / 208 working standard hours per month in Pakistan)
    const otBaseHourly = basicComponent / (statConfigs.standardMonthlyHours || 208);
    overtimePay = overtimeHours * otBaseHourly * (siteRule.overtimeMultiplier ?? statConfigs.overtimeMultiplier ?? 2);
  }
  
  const periodAdjustments = payrollAdjustments.filter(item => item.employeeId === employee.id
    && item.periodMonth === month && item.periodYear === year && item.status === 'Approved' && !item.payrollRunId);
  const adjustmentTotal = (type: PayrollAdjustment['type']) => periodAdjustments.filter(item => item.type === type).reduce((sum, item) => sum + item.amount, 0);
  const bonusEarnings = adjustmentTotal('Bonus');
  const commissionEarnings = adjustmentTotal('Commission');
  const arrearsEarnings = adjustmentTotal('Arrears');
  const reimbursements = adjustmentTotal('Reimbursement');
  const manualTaxAdjustment = adjustmentTotal('Tax Adjustment');
  // Every other approved component is itemised: earnings (fuel, rewards, tips…) and deductions (penalties, uniform, advances…).
  const adjustmentLines = periodAdjustments
    .filter(item => !DEDICATED_LINE_TYPES.includes(item.type))
    .reduce<NonNullable<Payslip['adjustmentLines']>>((lines, item) => {
      const kind = isDeductionType(item.type) ? 'deduction' : 'earning';
      const existing = lines.find(line => line.type === item.type);
      if (existing) existing.amount += item.amount; else lines.push({ type: item.type, amount: item.amount, kind });
      return lines;
    }, []);
  const otherEarningAdjustments = adjustmentLines.filter(line => line.kind === 'earning').reduce((sum, line) => sum + line.amount, 0);
  // The plain "Deduction" type keeps its old single line; catalogue deductions are itemised on top of it.
  const otherAdjustmentsDeduction = adjustmentTotal('Deduction') + adjustmentLines.filter(line => line.kind === 'deduction').reduce((sum, line) => sum + line.amount, 0);
  const taxableAdjustments = periodAdjustments.filter(item => item.taxable && !isDeductionType(item.type) && item.type !== 'Reimbursement').reduce((sum, item) => sum + item.amount, 0);
  const baseGrossSalary = Math.round(
    basicEarnings + houseRentAllowance + conveyanceAllowance + medicalAllowance + otherAllowances + overtimePay - unpaidLeaveDeduction
  );
  const grossSalary = baseGrossSalary + bonusEarnings + commissionEarnings + arrearsEarnings + otherEarningAdjustments + earlyComingReward;
  const perquisitesValue = Math.max(0, (employee.perquisiteVehicleMonthly || 0) + (employee.perquisiteAccommodationMonthly || 0) + (employee.perquisiteOtherMonthly || 0));
  const exemptAllowance = isDailyWager ? 0 : Math.round(Math.min(medicalAllowance, basicEarnings * Math.max(0, statConfigs.medicalAllowanceExemptPercentOfBasic ?? 0) / 100));
  const taxableGrossSalary = Math.max(0, baseGrossSalary + taxableAdjustments + perquisitesValue - exemptAllowance);
  // Approved adjustments belong to this period only; only the recurring part of taxable pay is projected forward.
  const recurringTaxableSalary = Math.max(0, taxableGrossSalary - taxableAdjustments);
  const oneOffTaxableIncome = taxableGrossSalary - recurringTaxableSalary;
  
  // 1. Income Tax Calculation (FBR)
  let incomeTaxDeduction = 0;
  let taxReconciliation = {
    taxYear: pakistanTaxYearForPeriod(month, year), taxableIncomeYtd: grossSalary,
    taxDeductedBeforeCurrentPeriod: 0, projectedAnnualTaxableIncome: grossSalary * 12,
    projectedAnnualTaxLiability: 0, surchargeAnnual: 0, incomeTaxDeduction: 0,
  };
  if (employee.fbrEnabled !== false) {
    taxReconciliation = calculateReconciledMonthlyTax(employee, recurringTaxableSalary, month, year, taxSlabs, historicalPayslips, statConfigs, oneOffTaxableIncome);
    incomeTaxDeduction = taxReconciliation.incomeTaxDeduction;
  }
  
  // 2. EOBI Calculation (Employees' Old-Age Benefits Institution)
  let eobiEmployeeDeduction = 0;
  let eobiEmployerContribution = 0;
  
  if (employee.eobiEnabled !== false) {
    if (employee.eobiNumber || !isDailyWager) {
      eobiEmployeeDeduction = Math.round((statConfigs.minimumWage * (statConfigs.eobiEmployeeRate / 100)));
      eobiEmployerContribution = Math.round((statConfigs.minimumWage * (statConfigs.eobiEmployerRate / 100)));
    }
  }
  
  // 3. PESSI / SESSI (Provincial Social Security)
  // Employer pays 6% of basic salary capped at maximum threshold (typically capped closely to minimum wage or defined limit, let's say max basic salary of 40,000 for PESSI)
  const pessiEmployerContribution = socialSecurityContribution(employee, branch?.province, statConfigs, basicEarnings, isDailyWager).amount;
  
  // 4. Provident Fund Deduction
  let providentFundDeduction = 0;
  let providentFundEmployerContribution = 0;
  if (employee.providentFundOptIn) {
    providentFundDeduction = Math.round(basicEarnings * (employee.providentFundRate / 100));
    providentFundEmployerContribution = providentFundDeduction; // Employer matches PF
  }
  
  // Loan / salary advance installment deduction
  // Capped at each loan's outstanding balance; loans disbursed after the period are not recovered yet.
  // The per-loan lines are what disbursement applies to the loan ledger.
  const loanDeductions = loanInstallmentsForPeriod(employee.id, loanAdvances, periodEnd);
  const loanRepaymentDeduction = loanDeductions.reduce((sum, line) => sum + line.amount, 0);

  const totalDeductions = Math.round(
    incomeTaxDeduction + manualTaxAdjustment + eobiEmployeeDeduction + providentFundDeduction + loanRepaymentDeduction + otherAdjustmentsDeduction + lateFineDeduction
  );

  const netSalary = Math.max(0, grossSalary + reimbursements - totalDeductions);

  // Resolve names via lookup
  const departmentName = departments.find(d => d.id === employee.departmentId)?.name || 'Unknown Dept';
  const designationTitle = designations.find(d => d.id === employee.designationId)?.title || 'Unknown Title';
  const branchName = branch?.name || 'Unknown Branch';

  return {
    id: `pay-${employee.id}-${month}-${year}`,
    payrollRunId: '',
    employeeId: employee.id,
    employeeName: employee.fullName,
    employeeCode: employee.employeeCode,
    cnic: employee.cnic,
    departmentName,
    designationTitle,
    branchName,
    bankName: employee.bankName,
    bankAccountNumber: employee.bankAccountNumber,
    iban: employee.iban,
    ...(statConfigs.companyOptions?.bankDetailsOptional ? { paymentMethod: paymentMethodOf(employee, statConfigs.companyOptions) } : {}),
    
    totalDaysInMonth,
    daysPresent: presentDays,
    daysAbsent: absentDays,
    daysLeave: leaveDays,
    unpaidLeaveDays,
    overtimeHours,
    overtimePay,
    
    basicEarnings: Math.round(basicEarnings),
    houseRentAllowance: Math.round(houseRentAllowance),
    conveyanceAllowance: Math.round(conveyanceAllowance),
    medicalAllowance: Math.round(medicalAllowance),
    otherAllowances,
    bonusEarnings,
    commissionEarnings,
    arrearsEarnings,
    reimbursements,
    otherAdjustmentsDeduction,
    manualTaxAdjustment,
    payrollAdjustmentIds: periodAdjustments.map(item => item.id),
    grossSalary,
    
    incomeTaxDeduction,
    ...taxReconciliation,
    eobiEmployeeDeduction,
    pessiEmployeeDeduction: 0, // usually paid 100% by employer in Pak
    providentFundDeduction,
    loanRepaymentDeduction,
    loanDeductions,
    unpaidLeaveDeduction: Math.round(unpaidLeaveDeduction),
    totalDeductions,
    netSalary,
    
    eobiEmployerContribution,
    pessiEmployerContribution,
    providentFundEmployerContribution,
    province: branch?.province,
    paidDays: presentDays + paidLeaveDays + (halfDays * 0.5),
    scheduledWorkingDays,
    notJoinedDays,
    absenceDeductionBasis,
    attendanceSource: register ? 'Certified Register' : 'Attendance Logs',
    explicitAbsentDays,
    lateDays,
    lateFineDeduction,
    earlyDays,
    earlyComingReward,
    absentDeductionDays,
    adjustmentLines,
    taxableIncomeThisPeriod: taxableGrossSalary,
    perquisitesValue,
    exemptAllowance,
    runType: 'Regular',
    statutoryConfigId: statConfigs.id,
    calculationVersion: 'PK-PAYROLL-3.0-YTD',
    periodMonth: month,
    periodYear: year
  };
}

export const DEFAULT_ROLES: Role[] = [
  {
    id: 'role-admin',
    name: 'Super Admin',
    description: 'Full administrative control of the system, including access permissions and roles.',
    permissions: ['view_dashboard', 'manage_employees', 'manage_attendance', 'manage_mobile_duty', 'manage_leaves', 'manage_payroll', 'manage_settings', 'manage_access']
  },
  {
    id: 'role-hr',
    name: 'HR Manager',
    description: 'Manages employee directories, leaves, and attendance records.',
    permissions: ['view_dashboard', 'manage_employees', 'manage_attendance', 'manage_mobile_duty', 'manage_leaves']
  },
  {
    id: 'role-payroll',
    name: 'Payroll Specialist',
    description: 'Processes payroll run cycles, statutory calculations, and bank advice sheets.',
    permissions: ['view_dashboard', 'manage_payroll']
  },
  {
    id: 'role-employee',
    name: 'Employee',
    description: 'Standard access to personal dashboard and attendance simulation.',
    permissions: ['view_dashboard']
  },
  {
    id: 'role-kiosk',
    name: 'Kiosk Terminal',
    description: 'Dedicated account for locking a device into Kiosk Attendance Terminal mode.',
    permissions: ['use_kiosk']
  }
];

// Accounts are created through the initial administrator setup flow; never seed credentials.
export const DEFAULT_USERS: UserAccount[] = [];

// Pakistan Public Holidays 2026
export const DEFAULT_HOLIDAYS: Holiday[] = [
  { id: 'hol-01', name: 'Kashmir Day', date: '2026-02-05', type: 'Public', isRecurring: true, description: 'National day of solidarity with Kashmir' },
  { id: 'hol-02', name: 'Pakistan Day', date: '2026-03-23', type: 'Public', isRecurring: true, description: 'Lahore Resolution anniversary' },
  { id: 'hol-03', name: 'Eid ul Fitr (Day 1)', date: '2026-03-31', type: 'Public', isRecurring: false, description: 'End of Ramadan' },
  { id: 'hol-04', name: 'Eid ul Fitr (Day 2)', date: '2026-04-01', type: 'Public', isRecurring: false, description: 'End of Ramadan (Day 2)' },
  { id: 'hol-05', name: 'Eid ul Fitr (Day 3)', date: '2026-04-02', type: 'Public', isRecurring: false, description: 'End of Ramadan (Day 3)' },
  { id: 'hol-06', name: 'Labour Day', date: '2026-05-01', type: 'Public', isRecurring: true, description: 'International Workers Day' },
  { id: 'hol-07', name: 'Eid ul Adha (Day 1)', date: '2026-06-08', type: 'Public', isRecurring: false, description: 'Festival of Sacrifice' },
  { id: 'hol-08', name: 'Eid ul Adha (Day 2)', date: '2026-06-09', type: 'Public', isRecurring: false, description: 'Festival of Sacrifice (Day 2)' },
  { id: 'hol-09', name: 'Eid ul Adha (Day 3)', date: '2026-06-10', type: 'Public', isRecurring: false, description: 'Festival of Sacrifice (Day 3)' },
  { id: 'hol-10', name: 'Independence Day', date: '2026-08-14', type: 'Public', isRecurring: true, description: 'Pakistan Independence Day' },
  { id: 'hol-11', name: 'Iqbal Day', date: '2026-11-09', type: 'Public', isRecurring: true, description: 'Allama Iqbal birthday' },
  { id: 'hol-12', name: 'Quaid-e-Azam Day', date: '2026-12-25', type: 'Public', isRecurring: true, description: 'Birthday of Quaid-e-Azam Muhammad Ali Jinnah' },
  { id: 'hol-c1', name: 'Company Foundation Day', date: '2026-07-15', type: 'Company', isRecurring: true, description: 'Annual company foundation celebration' }
];

// Sample Loan & Advance Records
export const DEFAULT_LOAN_ADVANCES: LoanAdvance[] = [
  {
    id: 'loan-001',
    employeeId: 'emp1',
    type: 'Loan',
    principalAmount: 150000,
    approvedAmount: 150000,
    disbursedDate: '2026-04-01',
    totalInstallments: 6,
    remainingInstallments: 4,
    monthlyInstallment: 25000,
    totalRepaid: 50000,
    reason: 'Home repair and renovation',
    status: 'Active',
    appliedOn: '2026-03-20',
    approvedBy: 'admin',
    approvedOn: '2026-03-25'
  },
  {
    id: 'loan-002',
    employeeId: 'emp3',
    type: 'Advance',
    principalAmount: 30000,
    approvedAmount: 30000,
    disbursedDate: '2026-05-15',
    totalInstallments: 2,
    remainingInstallments: 1,
    monthlyInstallment: 15000,
    totalRepaid: 15000,
    reason: 'Medical emergency',
    status: 'Active',
    appliedOn: '2026-05-10',
    approvedBy: 'admin',
    approvedOn: '2026-05-12'
  }
];

// Sample Salary Revisions
export const DEFAULT_SALARY_REVISIONS: SalaryRevision[] = [
  {
    id: 'rev-001',
    employeeId: 'emp1',
    previousSalary: 150000,
    newSalary: 180000,
    incrementAmount: 30000,
    incrementPercentage: 20,
    effectiveDate: '2026-01-01',
    reason: 'Annual performance appraisal increment',
    approvedBy: 'Sara Ahmed',
    approvedOn: '2025-12-20',
    type: 'Annual Increment'
  },
  {
    id: 'rev-002',
    employeeId: 'emp2',
    previousSalary: 200000,
    newSalary: 230000,
    incrementAmount: 30000,
    incrementPercentage: 15,
    effectiveDate: '2026-01-01',
    reason: 'Promotion to Senior HR Manager',
    approvedBy: 'admin',
    approvedOn: '2025-12-18',
    type: 'Promotion'
  },
  {
    id: 'rev-003',
    employeeId: 'emp4',
    previousSalary: 60000,
    newSalary: 65000,
    incrementAmount: 5000,
    incrementPercentage: 8.33,
    effectiveDate: '2026-03-01',
    reason: 'Mid-year performance bonus conversion',
    approvedBy: 'Sara Ahmed',
    approvedOn: '2026-02-28',
    type: 'Adjustment'
  }
];

// ─── Performance Reviews Seed Data ───────────────────────────────────────────
export const DEFAULT_PERFORMANCE_REVIEWS: PerformanceReview[] = [
  {
    id: 'pr-001',
    employeeId: 'emp1',
    reviewerId: 'sara.hr',
    period: 'Annual-2025',
    reviewDate: '2026-01-15',
    kpis: [
      { kpi: 'Technical Delivery', weight: 40, selfScore: 4, managerScore: 4, comment: 'Delivered all sprint tasks on time' },
      { kpi: 'Code Quality', weight: 30, selfScore: 4, managerScore: 3, comment: 'Needs more unit test coverage' },
      { kpi: 'Team Collaboration', weight: 20, selfScore: 5, managerScore: 5, comment: 'Excellent team player' },
      { kpi: 'Attendance & Punctuality', weight: 10, selfScore: 4, managerScore: 4, comment: 'Minor late arrivals' }
    ],
    overallSelfRating: 4.2,
    overallManagerRating: 4.0,
    strengths: 'Strong technical skills, proactive problem solver, excellent communication with cross-functional teams.',
    areasOfImprovement: 'Needs to improve documentation habits and unit test coverage for production code.',
    managerComments: 'Ali has been a strong contributor throughout 2025. Recommended for 20% increment and senior role consideration.',
    status: 'Acknowledged',
    incrementRecommended: true,
    incrementPercent: 20
  },
  {
    id: 'pr-002',
    employeeId: 'emp2',
    reviewerId: 'admin',
    period: 'Annual-2025',
    reviewDate: '2026-01-18',
    kpis: [
      { kpi: 'HR Policy Compliance', weight: 35, selfScore: 5, managerScore: 5 },
      { kpi: 'Recruitment Efficiency', weight: 25, selfScore: 4, managerScore: 4 },
      { kpi: 'Employee Relations', weight: 25, selfScore: 5, managerScore: 5 },
      { kpi: 'Reporting Accuracy', weight: 15, selfScore: 4, managerScore: 4 }
    ],
    overallSelfRating: 4.7,
    overallManagerRating: 4.6,
    strengths: 'Outstanding leadership in HR transformation, excellent employee advocacy, zero grievances filed in 2025.',
    areasOfImprovement: 'Digital HR adoption could be accelerated. Training calendar for 2026 needs early planning.',
    managerComments: 'Sara is a key pillar of our HR function. Promotion to Senior HR Manager with 15% increment approved.',
    status: 'Acknowledged',
    incrementRecommended: true,
    incrementPercent: 15
  }
];

// ─── Company Assets Seed Data ─────────────────────────────────────────────────
export const DEFAULT_COMPANY_ASSETS: CompanyAsset[] = [
  {
    id: 'ast-001', assetTag: 'ASSET-LPT-001', name: 'Dell Latitude 5420',
    category: 'Laptop', serialNumber: 'DL5420-KHI-001', purchaseDate: '2023-03-15',
    purchaseCost: 185000, condition: 'Good', assignedTo: 'emp1',
    assignedDate: '2023-03-20', status: 'Assigned', notes: 'Primary development machine'
  },
  {
    id: 'ast-002', assetTag: 'ASSET-MOB-001', name: 'Samsung Galaxy A54',
    category: 'Mobile', serialNumber: 'SGA54-KHI-002', purchaseDate: '2023-06-01',
    purchaseCost: 65000, condition: 'Good', assignedTo: 'emp2',
    assignedDate: '2023-06-05', status: 'Assigned'
  },
  {
    id: 'ast-003', assetTag: 'ASSET-LPT-002', name: 'HP EliteBook 840',
    category: 'Laptop', serialNumber: 'HPE840-LHR-001', purchaseDate: '2022-11-10',
    purchaseCost: 195000, condition: 'Fair', assignedTo: 'emp3',
    assignedDate: '2022-11-15', status: 'Assigned', notes: 'Finance team machine, minor wear'
  },
  {
    id: 'ast-004', assetTag: 'ASSET-VHC-001', name: 'Toyota Hilux Revo (LHR-1234)',
    category: 'Vehicle', serialNumber: 'THL2024-LHR-001', purchaseDate: '2024-01-10',
    purchaseCost: 8500000, condition: 'Good', assignedTo: 'emp4',
    assignedDate: '2024-01-15', status: 'Assigned', notes: 'Logistics Supervisor field vehicle'
  },
  {
    id: 'ast-005', assetTag: 'ASSET-LPT-003', name: 'Lenovo ThinkPad E15',
    category: 'Laptop', serialNumber: 'LNV-E15-KHI-003', purchaseDate: '2025-02-20',
    purchaseCost: 160000, condition: 'New', status: 'Available'
  },
  {
    id: 'ast-006', assetTag: 'ASSET-SIM-001', name: 'Jazz Corporate SIM (0302-1234567)',
    category: 'SIM Card', purchaseDate: '2023-01-01',
    purchaseCost: 500, condition: 'Good', assignedTo: 'emp1',
    assignedDate: '2023-01-10', status: 'Assigned'
  }
];

// ─── Job Postings Seed Data ───────────────────────────────────────────────────
export const DEFAULT_JOB_POSTINGS: JobPosting[] = [
  {
    id: 'job-001', title: 'Senior React Developer', departmentId: 'd1', branchId: 'b1',
    vacancies: 2, experienceRequired: '3-5 years', qualificationRequired: 'BS Computer Science or equivalent',
    salaryRange: 'PKR 150,000 – 200,000', jobType: 'Full Time',
    postedDate: '2026-06-01', closingDate: '2026-06-30', status: 'Open',
    description: 'We are looking for experienced React developers to join our growing IT team. Candidates must have hands-on experience with TypeScript, PostgreSQL, and modern CI/CD workflows.'
  },
  {
    id: 'job-002', title: 'Logistics Coordinator', departmentId: 'd3', branchId: 'b2',
    vacancies: 1, experienceRequired: '1-3 years', qualificationRequired: 'Graduation in Supply Chain or Business',
    salaryRange: 'PKR 50,000 – 70,000', jobType: 'Full Time',
    postedDate: '2026-05-15', closingDate: '2026-06-15', status: 'Filled',
    description: 'Coordinate inbound and outbound logistics, manage dispatch schedules, and maintain warehouse inventory records.'
  },
  {
    id: 'job-003', title: 'HR Executive (Intern)', departmentId: 'd2', branchId: 'b1',
    vacancies: 1, experienceRequired: 'Fresh / 6 months', qualificationRequired: 'BBA/MBA HR in progress or completed',
    salaryRange: 'PKR 25,000 – 35,000', jobType: 'Internship',
    postedDate: '2026-06-10', closingDate: '2026-07-10', status: 'Open',
    description: 'Support HR team with recruitment coordination, employee onboarding, payroll data entry, and compliance documentation.'
  }
];

// ─── Job Applications Seed Data ───────────────────────────────────────────────
export const DEFAULT_JOB_APPLICATIONS: JobApplication[] = [
  {
    id: 'app-001', jobPostingId: 'job-001', applicantName: 'Fahad Iqbal',
    applicantEmail: 'fahad.iqbal@gmail.com', applicantPhone: '0321-9988776',
    cnic: '42101-8877665-1', currentSalary: 110000, expectedSalary: 175000,
    appliedDate: '2026-06-05', stage: 'Interviewed',
    interviewDate: '2026-06-15', interviewNotes: 'Strong React skills. Needs PostgreSQL deepening. Recommended for round 2.'
  },
  {
    id: 'app-002', jobPostingId: 'job-001', applicantName: 'Zainab Malik',
    applicantEmail: 'zainab.m.dev@outlook.com', applicantPhone: '0333-5544332',
    cnic: '42201-7766554-2', currentSalary: 130000, expectedSalary: 185000,
    appliedDate: '2026-06-08', stage: 'Interview Scheduled',
    interviewDate: '2026-06-25', interviewNotes: ''
  },
  {
    id: 'app-003', jobPostingId: 'job-001', applicantName: 'Bilal Hashmi',
    applicantEmail: 'bilal.hashmi.codes@gmail.com', applicantPhone: '0300-4433221',
    cnic: '35201-6655443-3', currentSalary: 95000, expectedSalary: 160000,
    appliedDate: '2026-06-12', stage: 'Shortlisted'
  },
  {
    id: 'app-004', jobPostingId: 'job-003', applicantName: 'Sana Baig',
    applicantEmail: 'sana.baig.hr@yahoo.com', applicantPhone: '0312-3344556',
    cnic: '42101-3344556-4', currentSalary: 0, expectedSalary: 30000,
    appliedDate: '2026-06-14', stage: 'Applied'
  }
];

// ─── Gratuity Settlements Seed Data ──────────────────────────────────────────
export const DEFAULT_GRATUITY_SETTLEMENTS: GratuitySettlement[] = [];

// ─── App Notifications Seed Data ─────────────────────────────────────────────
export const DEFAULT_NOTIFICATIONS: AppNotification[] = [
  {
    id: 'notif-001', type: 'payroll_processed', title: 'June 2026 Payroll Processed',
    message: 'Payroll for June 2026 has been approved. Net disbursement: PKR 614,000 for 6 employees.',
    createdAt: '2026-06-17T10:30:00Z', readBy: [], priority: 'high'
  },
  {
    id: 'notif-002', type: 'leave_approved', title: 'Annual Leave Approved',
    message: 'Your annual leave request (Jun 22–30) has been approved by Sara Ahmed.',
    targetEmployeeId: 'emp6', createdAt: '2026-06-18T09:00:00Z', readBy: [], priority: 'medium'
  },
  {
    id: 'notif-003', type: 'loan_approved', title: 'Salary Advance Approved',
    message: 'Your salary advance of PKR 30,000 has been approved and disbursed. Installments: PKR 15,000/month x 2.',
    targetEmployeeId: 'emp3', createdAt: '2026-05-12T11:00:00Z', readBy: ['emp3'], priority: 'medium'
  },
  {
    id: 'notif-004', type: 'holiday_reminder', title: 'Upcoming Holiday: Eid ul Adha',
    message: 'Office will remain closed June 8–10, 2026 for Eid ul Adha. Please plan your work accordingly.',
    createdAt: '2026-06-05T08:00:00Z', readBy: [], priority: 'low'
  },
  {
    id: 'notif-005', type: 'review_due', title: 'Performance Reviews Due',
    message: 'H1-2026 performance reviews are due by July 15. Please submit self-assessments.',
    createdAt: '2026-06-20T09:00:00Z', readBy: [], priority: 'high'
  }
];
