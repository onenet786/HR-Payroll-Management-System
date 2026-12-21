/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useRef, useEffect, useCallback } from 'react';
import { DateField } from './DateField';
import {
  ShieldCheck, MapPin, Camera, CameraOff, Fingerprint, AlertCircle, Clock, LogOut, LogIn, Briefcase, MapPinned,
  House, CalendarDays, ReceiptText, ScanFace, Plus, X, Download, ChevronRight, Info, LoaderCircle, Bell, Wallet,
  FileWarning, Paperclip, KeyRound, Share2
} from 'lucide-react';
import { AppBar, BottomNav, BottomSheet, EmptyIllustration, Initials, ProgressRing, SectionHeader, StatusChip, Stepper, SuccessCheck, leaveStatusTone, type Tone } from './mobile/ui';
import { PayslipView } from './mobile/PayslipView';
import './mobile/mobile.css';
import { uploadEmployeeDocument } from '../utils/employeeDocuments';
import { downloadPayslipPdf, payslipPdfBytes } from '../data/payslipPdf';
import { leaveBalanceError, leaveBalances } from '../data/leavePolicy';
import type { StatutoryConfig } from '../types';
import { Employee, AttendanceLog, LeaveRequest, Payslip, PayrollRun, UserAccount, MobileAttendanceAction, MobilePunchDetails, MobileDutyAuthorization, AppNotification } from '../types';
import { motion, AnimatePresence } from 'motion/react';
import { assessBrowserFaceDetection, createFaceDescriptorFromVideo, findBestFaceMatch, hasFaceEnrollment, FACE_VERIFY_THRESHOLD } from '../utils/faceRecognition';
import { performActiveLiveness, randomLivenessOrder } from '../utils/faceLiveness';

/** Required-field asterisk for the employee app. */
function MobileRequiredMark() {
  return <span className="ml-0.5 font-bold text-rose-700" aria-hidden="true" title="Required">*</span>;
}

/** "Fields marked * are required." line for the employee app. */
function MobileRequiredNote() {
  return <p className="text-[13px] text-slate-600">Fields marked <span className="font-bold text-rose-700">*</span> are required.</p>;
}

/** Minutes since midnight for "HH:MM[:SS]", or null. */
function minutesOf(time?: string): number | null {
  if (!time) return null;
  const [h, m, s] = time.split(':').map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
  return h * 60 + m + (Number.isFinite(s) ? s / 60 : 0);
}

/** "09:02:11" → "9:02 AM". */
function clock12(time?: string): string {
  const minutes = minutesOf(time);
  if (minutes === null) return '';
  const h = Math.floor(minutes / 60) % 24;
  const m = Math.floor(minutes % 60);
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

function durationLabel(totalMinutes: number): string {
  const whole = Math.max(0, Math.floor(totalMinutes));
  return `${Math.floor(whole / 60)}h ${String(whole % 60).padStart(2, '0')}m`;
}

const LEAVE_RING_COLORS: Record<string, string> = { Casual: '#059669', Sick: '#0284c7', Annual: '#7c3aed', Maternity: '#db2777', Paternity: '#2563eb', Hajj: '#b45309' };

const periodLabel = (payslip: Payslip, month: 'long' | 'short' = 'long') => payslip.periodMonth && payslip.periodYear
  ? new Date(payslip.periodYear, payslip.periodMonth - 1).toLocaleString('en-PK', { month, year: 'numeric' })
  : 'Payroll period';

interface MobileAppProps {
  employees: Employee[];
  attendances: AttendanceLog[];
  mobileDutyAuthorizations: MobileDutyAuthorization[];
  leaves: LeaveRequest[];
  // Resolve false when the request was not saved (the user has been told why).
  onApplyLeave: (leave: LeaveRequest) => void | Promise<boolean | void>;
  onSimulatePunch: (employeeId: string, punchIn: string, punchOut: string, method: string, lat?: number, lon?: number, locationAccuracyMeters?: number, locationCapturedAt?: string, locationAddress?: string, mobileDetails?: MobilePunchDetails) => void | Promise<void>;
  onAddRegularization: (employeeId: string, date: string, reason: string, evidenceDocumentIds?: string[]) => void | Promise<boolean | void>;
  hideMockPhoneFrame?: boolean;
  loggedInUser?: UserAccount;
  onLogout?: () => void;
  payrollPayslips?: Payslip[];
  leaveConfig?: Pick<StatutoryConfig, 'leaveEntitlements' | 'annualLeaveDaysPerYear'>;
  payrollRuns?: PayrollRun[];
  notifications?: AppNotification[];
  onMarkNotificationRead?: (id: string) => void;
  /** Web self-service only: opens the change-password dialog from inside the app. */
  onChangePassword?: () => void;
}

type PunchStep = 'preview' | 'done';
type BiometricStatus = 'idle' | 'scanning' | 'success' | 'failed' | 'unsupported';

function nowTimeStr() {
  const n = new Date();
  return `${String(n.getHours()).padStart(2, '0')}:${String(n.getMinutes()).padStart(2, '0')}:${String(n.getSeconds()).padStart(2, '0')}`;
}

function localDateStr(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

const actionLabel = (action: MobileAttendanceAction) => ({
  'workday-in': 'Start Day',
  'workday-out': 'Finish Day',
  'visit-in': 'Client / Field Check In',
  'visit-out': 'Client / Field Check Out',
}[action]);

// True when running inside Capacitor native shell (Android/iOS APK)
const isCapacitorApp = !!(window as any).Capacitor?.isNativePlatform?.();
const biometricCredentialIds = new Map<string, string>();

export function MobileApp({
  employees,
  attendances,
  mobileDutyAuthorizations,
  leaves,
  onApplyLeave,
  onSimulatePunch,
  onAddRegularization,
  hideMockPhoneFrame,
  loggedInUser,
  onLogout,
  payrollPayslips = [],
  leaveConfig,
  payrollRuns = [],
  notifications = [],
  onMarkNotificationRead,
  onChangePassword
}: MobileAppProps) {
  const [mobileTab, setMobileTab] = useState<'home' | 'punch' | 'leave' | 'payslips'>('home');
  const [selectedPayslipId, setSelectedPayslipId] = useState('');
  const [payslipLanguage, setPayslipLanguage] = useState<'en' | 'ur'>('en');
  const [regEvidence, setRegEvidence] = useState<File | null>(null);
  const [regSubmitting, setRegSubmitting] = useState(false);
  const [waNotice, setWaNotice] = useState<string | null>(null);
  const [currentTime, setCurrentTime] = useState(new Date());

  // Camera + biometric state
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraReady, setCameraReady] = useState(false);
  const [capturedPhoto, setCapturedPhoto] = useState<string | null>(null);
  const [gpsCoords, setGpsCoords] = useState<{ lat: number; lon: number; address?: string; accuracy?: number } | null>(null);
  // Presentation-only state: the time the last action was saved, the leave bottom sheet, and an action picked on Home.
  const [completedAt, setCompletedAt] = useState('');
  const [leaveSheetOpen, setLeaveSheetOpen] = useState(false);
  const requestedActionRef = useRef<MobileAttendanceAction | null>(null);
  const [punchPhase, setPunchPhase] = useState<'choose' | 'verify'>('choose');
  const [regSheetOpen, setRegSheetOpen] = useState(false);
  const [liveGps, setLiveGps] = useState<{ state: 'idle' | 'acquiring' | 'fix' | 'unavailable'; accuracy?: number }>({ state: 'idle' });
  const [biometricStatus, setBiometricStatus] = useState<BiometricStatus>('idle');
  const [biometricSupported, setBiometricSupported] = useState(false);
  const [punchStep, setPunchStep] = useState<PunchStep>('preview');
  const [punchMethod, setPunchMethod] = useState('');
  const [faceStatus, setFaceStatus] = useState('Center your face inside the oval.');
  const [selectedAction, setSelectedAction] = useState<MobileAttendanceAction>('workday-in');
  const [completedAction, setCompletedAction] = useState<MobileAttendanceAction | null>(null);
  const [completedMethod, setCompletedMethod] = useState<'Biometric' | 'Camera'>('Camera');
  const [punchReason, setPunchReason] = useState({ category: 'Work from home', note: '', clientName: '' });
  const facePunchBusyRef = useRef(false);
  const autoFaceStableFramesRef = useRef(0);

  // Forms state
  const [leaveForm, setLeaveForm] = useState({
    leaveType: 'Casual' as 'Casual' | 'Sick' | 'Annual' | 'Unpaid',
    startDate: localDateStr(),
    endDate: localDateStr(new Date(Date.now() + 86400000)),
    reason: ''
  });
  const [regForm, setRegForm] = useState({
    date: localDateStr(new Date(Date.now() - 86400000)),
    reason: ''
  });

  // Fail closed: never substitute another employee when the authenticated profile is unlinked or invalid.
  const currentEmp = loggedInUser?.employeeId
    ? employees.find(e => e.id === loggedInUser.employeeId)
    : undefined;
  const myPunches = attendances.filter(a => a.employeeId === currentEmp?.id);
  const todayStr = localDateStr();
  const activeMobileDuty = mobileDutyAuthorizations.find(item => item.employeeId === currentEmp?.id && item.status === 'Approved' && item.validFrom <= todayStr && item.validTo >= todayStr);
  const todayAttendance = myPunches.find(p => p.date === todayStr);
  const isWorkdayActive = Boolean(todayAttendance?.punchIn && !todayAttendance?.punchOut);
  const isWorkdayComplete = Boolean(todayAttendance?.punchOut);
  const activeVisit = todayAttendance?.fieldVisits?.find(visit => !visit.checkOut);
  const authorizationAllowsVisits = Boolean(activeMobileDuty && (
    activeMobileDuty.allowFieldVisits
    || ['Client visit', 'Market / field duty', 'Out of station', 'Official travel', 'Direct reporting to worksite'].includes(activeMobileDuty.dutyType)
  ));
  const canSubmitSelectedAction = Boolean(activeMobileDuty) && (selectedAction === 'workday-in' ? !todayAttendance?.punchIn
    : selectedAction === 'workday-out' ? isWorkdayActive && !activeVisit
    : selectedAction === 'visit-in' ? authorizationAllowsVisits && isWorkdayActive && !activeVisit
    : authorizationAllowsVisits && Boolean(activeVisit));
  const nextAction: MobileAttendanceAction | null = !todayAttendance?.punchIn ? 'workday-in'
    : activeVisit ? 'visit-out'
    : isWorkdayActive ? (authorizationAllowsVisits ? 'visit-in' : 'workday-out')
    : null;
  // Employees cannot read payroll runs; the server then sends only payslips of disbursed runs. Staff who can
  // read runs (previewing the app) still see disbursed payslips only.
  const disbursedPayrollRunIds = payrollRuns.length ? new Set(payrollRuns.filter(run => run.status === 'Disbursed').map(run => run.id)) : null;
  const myPayslips = currentEmp
    ? payrollPayslips
      .filter(payslip => !disbursedPayrollRunIds || disbursedPayrollRunIds.has(payslip.payrollRunId))
      .filter(payslip => payslip.employeeId === currentEmp.id)
      .sort((left, right) => (right.periodYear || 0) - (left.periodYear || 0) || (right.periodMonth || 0) - (left.periodMonth || 0))
    : [];
  const myPayslip = myPayslips[0] || null;
  const selectedPayslip = myPayslips.find(payslip => payslip.id === selectedPayslipId) || myPayslip;
  const leaveYear = new Date().getFullYear();
  const myLeaveRequests = leaves
    .filter(leave => leave.employeeId === currentEmp?.id && leave.startDate.slice(0, 4) === String(leaveYear))
    .sort((left, right) => (right.appliedOn || '').localeCompare(left.appliedOn || ''));
  const approvedLeaveDays = myLeaveRequests
    .filter(leave => leave.status === 'Approved')
    .reduce((sum, leave) => sum + leave.totalDays, 0);
  const pendingLeaveDays = myLeaveRequests
    .filter(leave => leave.status === 'Pending')
    .reduce((sum, leave) => sum + leave.totalDays, 0);
  const currentYearBalances = currentEmp ? leaveBalances(currentEmp, leaves, new Date().getFullYear(), leaveConfig) : [];
  const leaveUsage = (['Casual', 'Sick', 'Annual', 'Unpaid'] as const).map(type => ({
    type,
    approved: myLeaveRequests.filter(leave => leave.leaveType === type && leave.status === 'Approved').reduce((sum, leave) => sum + leave.totalDays, 0),
    pending: myLeaveRequests.filter(leave => leave.leaveType === type && leave.status === 'Pending').reduce((sum, leave) => sum + leave.totalDays, 0),
    remaining: currentYearBalances.find(balance => balance.type === type)?.remaining,
  }));
  const payslipPeriod = myPayslip?.periodMonth && myPayslip.periodYear
    ? new Date(myPayslip.periodYear, myPayslip.periodMonth - 1).toLocaleString('en-PK', { month: 'long', year: 'numeric' })
    : 'Latest approved period';
  const selectedPayslipPeriod = selectedPayslip?.periodMonth && selectedPayslip.periodYear
    ? new Date(selectedPayslip.periodYear, selectedPayslip.periodMonth - 1).toLocaleString('en-PK', { month: 'long', year: 'numeric' })
    : 'Payroll period';

  useEffect(() => {
    if (!activeMobileDuty && mobileTab === 'punch') setMobileTab('home');
  }, [activeMobileDuty, mobileTab]);

  // Each tab opens at its top, under the sticky app bar.
  const screenScrollRef = useRef<HTMLElement>(null);
  useEffect(() => { screenScrollRef.current?.scrollTo({ top: 0 }); }, [mobileTab]);

  // Clock tick
  useEffect(() => {
    const id = setInterval(() => setCurrentTime(new Date()), 1000);
    return () => clearInterval(id);
  }, []);

  const triggerWaToast = (msg: string) => {
    setWaNotice(msg);
    setTimeout(() => setWaNotice(null), 4500);
  };

  // ── Camera ────────────────────────────────────────────────────────────────
  const stopCamera = useCallback(() => {
    streamRef.current?.getTracks().forEach(t => t.stop());
    streamRef.current = null;
    setCameraReady(false);
  }, []);

  const startCamera = useCallback(async () => {
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError('Camera API not supported in this browser.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 480 }, height: { ideal: 360 } },
        audio: false
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        videoRef.current.onloadedmetadata = () => setCameraReady(true);
      }
      setCameraError(null);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('Permission') || msg.includes('NotAllowed')) {
        setCameraError('Camera access denied. Please allow camera in browser settings.');
      } else if (msg.includes('NotFound') || msg.includes('DevicesNotFound')) {
        setCameraError('No camera detected on this device.');
      } else setCameraError('Could not start camera.');
    }
  }, []);

  useEffect(() => {
    if (mobileTab === 'punch') {
      setPunchStep('preview');
      setCapturedPhoto(null);
      setGpsCoords(null);
      setBiometricStatus('idle');
      setFaceStatus('Center your face inside the oval.');
      setCompletedAction(null);
      const requested = requestedActionRef.current;
      requestedActionRef.current = null;
      setSelectedAction(requested ?? (!todayAttendance?.punchIn ? 'workday-in' : activeVisit ? 'visit-out' : isWorkdayActive ? (authorizationAllowsVisits ? 'visit-in' : 'workday-out') : 'workday-out'));
      setPunchPhase('choose');
      checkBiometricSupport();
    }
  }, [mobileTab]);

  // The front camera runs only on the verification step, so it is not switched on while the employee is still
  // choosing the action and typing the reason. Verification, GPS and saving are unchanged.
  useEffect(() => {
    if (mobileTab === 'punch' && punchPhase === 'verify' && punchStep === 'preview') startCamera();
    else stopCamera();
    return () => stopCamera();
  }, [mobileTab, punchPhase, punchStep, startCamera, stopCamera]);

  // Live GPS indicator for the verification step (display only; the punch still takes its own fresh fix).
  useEffect(() => {
    if (mobileTab !== 'punch' || punchPhase !== 'verify' || punchStep !== 'preview') { setLiveGps({ state: 'idle' }); return; }
    if (!navigator.geolocation) { setLiveGps({ state: 'unavailable' }); return; }
    setLiveGps({ state: 'acquiring' });
    const id = navigator.geolocation.watchPosition(
      pos => setLiveGps({ state: 'fix', accuracy: pos.coords.accuracy }),
      () => setLiveGps({ state: 'unavailable' }),
      { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 },
    );
    return () => navigator.geolocation.clearWatch(id);
  }, [mobileTab, punchPhase, punchStep]);

  const captureFrame = (): string | null => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas || video.videoWidth === 0) return null;
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext('2d')?.drawImage(video, 0, 0);
    return canvas.toDataURL('image/jpeg', 0.85);
  };

  // ── Biometric (Capacitor native on APK; WebAuthn fallback in browser) ───────
  const checkBiometricSupport = async () => {
    if (isCapacitorApp) {
      try {
        const result = await (window as any).Capacitor.Plugins.BiometricPlugin.checkAvailability();
        setBiometricSupported(result?.available === true);
      } catch { setBiometricSupported(false); }
    } else if (window.PublicKeyCredential) {
      try {
        const ok = await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
        setBiometricSupported(ok);
      } catch { setBiometricSupported(false); }
    } else {
      setBiometricSupported(false);
    }
  };

  const getBiometricCredKey = (empId: string) => `biometric_cred_${empId}`;

  const registerBiometric = async (emp: Employee): Promise<boolean> => {
    try {
      const challenge = crypto.getRandomValues(new Uint8Array(32));
      const userId = new TextEncoder().encode(emp.id);
      const cred = await navigator.credentials.create({
        publicKey: {
          challenge,
          rp: { name: 'HR Management System', id: window.location.hostname || 'localhost' },
          user: { id: userId, name: emp.id, displayName: 'Employee' },
          pubKeyCredParams: [
            { type: 'public-key', alg: -7 },
            { type: 'public-key', alg: -257 }
          ],
          authenticatorSelection: {
            authenticatorAttachment: 'platform',
            userVerification: 'required',
            residentKey: 'preferred'
          },
          timeout: 60000
        }
      }) as PublicKeyCredential | null;
      if (cred) {
        const credIdB64 = btoa(String.fromCharCode(...new Uint8Array(cred.rawId)));
        biometricCredentialIds.set(getBiometricCredKey(emp.id), credIdB64);
        return true;
      }
    } catch { console.warn('Biometric registration failed.'); }
    return false;
  };

  const verifyBiometric = async (empId: string): Promise<boolean> => {
    const saved = biometricCredentialIds.get(getBiometricCredKey(empId));
    try {
      const challenge = crypto.getRandomValues(new Uint8Array(32));
      const allowCredentials: PublicKeyCredentialDescriptor[] = saved
        ? [{ type: 'public-key', id: Uint8Array.from(atob(saved), c => c.charCodeAt(0)) }]
        : [];
      await navigator.credentials.get({
        publicKey: { challenge, allowCredentials, userVerification: 'required', timeout: 60000 }
      });
      return true;
    } catch { return false; }
  };

  // ── Punch handlers ─────────────────────────────────────────────────────────
  // Async so we can await GPS before writing to the server
  const finishPunch = async (method: string) => {
    if (!currentEmp) return;
    if (!activeMobileDuty) throw new Error('Mobile attendance is not authorized for today.');
    if (!canSubmitSelectedAction) throw new Error(isWorkdayComplete ? 'Today’s workday is complete.' : 'This attendance action is not currently available.');
    const reasonCategory = activeMobileDuty.dutyType;
    const reasonNote = punchReason.note.trim();
    const clientName = punchReason.clientName.trim();
    if (!reasonCategory) throw new Error('Select a reason for this mobile action.');
    if (!reasonNote) throw new Error('Enter the business reason or visit details before verification.');
    if (selectedAction === 'visit-in' && !clientName) throw new Error('Enter the client or field location name.');
    const photo = captureFrame();
    setCapturedPhoto(photo);
    setPunchMethod(method);

    const timeStr = nowTimeStr();

    // Mobile attendance is location-bound. Require a fresh, reasonably accurate
    // device fix and persist its accuracy/timestamp with the database record.
    if (!navigator.geolocation) throw new Error('Location is unavailable on this device. Attendance was not recorded.');
    const pos = await new Promise<GeolocationPosition>((resolve, reject) => {
      navigator.geolocation.getCurrentPosition(resolve, reject, {
        maximumAge: 0,
        timeout: 12000,
        enableHighAccuracy: true,
      });
    });
    const lat = pos.coords.latitude;
    const lon = pos.coords.longitude;
    const accuracy = pos.coords.accuracy;
    if (![lat, lon, accuracy].every(Number.isFinite) || accuracy <= 0 || accuracy > 100) {
      throw new Error(`GPS accuracy is ${Math.round(accuracy || 0)} m. Move to an open area and retry (100 m required).`);
    }
    const locationCapturedAt = new Date(pos.timestamp).toISOString();
    let locationAddress = '';
    if (isCapacitorApp) {
      try {
        const resolved = await (window as any).Capacitor.Plugins.LocationPlugin.reverseGeocode({ latitude: lat, longitude: lon });
        locationAddress = String(resolved?.address || '').trim().slice(0, 300);
      } catch { /* Coordinates remain valid evidence when the device geocoder is unavailable. */ }
    }
    setGpsCoords({ lat, lon, address: locationAddress || undefined, accuracy });

    const details: MobilePunchDetails = { action: selectedAction, reasonCategory, reasonNote, verificationMethod: method === 'Biometric' ? 'Biometric' : 'Camera', ...(clientName && { clientName }) };
    const isOutAction = selectedAction === 'workday-out' || selectedAction === 'visit-out';
    await onSimulatePunch(currentEmp.id, isOutAction ? '' : timeStr, isOutAction ? timeStr : '', 'Mobile GPS', lat, lon, accuracy, locationCapturedAt, locationAddress, details);
    setCompletedAction(selectedAction);
    setCompletedMethod(details.verificationMethod === 'Biometric' ? 'Biometric' : 'Camera');
    setCompletedAt(timeStr);
    setPunchStep('done');
    setBiometricStatus('success');
    triggerWaToast(`✅ ${currentEmp.fullName}: ${actionLabel(selectedAction)} recorded at ${timeStr} via ${method}`);
  };

  const handleBiometricPunch = async () => {
    if (!currentEmp || !biometricSupported) return;
    setBiometricStatus('scanning');
    try {
      if (isCapacitorApp) {
        // Native Android BiometricPrompt via our registered Capacitor plugin
        await (window as any).Capacitor.Plugins.BiometricPlugin.authenticate({
          title: 'Attendance Verification',
          reason: `${actionLabel(selectedAction)} — ${currentEmp.fullName}`
        });
        finishPunch('Biometric');
      } else {
        // WebAuthn for Chrome/Edge browser (desktop/web)
        const hasCredential = !!biometricCredentialIds.get(getBiometricCredKey(currentEmp.id));
        const ok = hasCredential
          ? await verifyBiometric(currentEmp.id)
          : await registerBiometric(currentEmp);
        if (ok) finishPunch('Biometric');
        else setBiometricStatus('failed');
      }
    } catch {
      setBiometricStatus('failed');
    }
  };

  const handleCameraPunch = useCallback(async () => {
    const video = videoRef.current;
    if (!currentEmp || !video || facePunchBusyRef.current) return;
    facePunchBusyRef.current = true;
    setBiometricStatus('scanning');
    try {
      if (!cameraReady) throw new Error('Front camera is not ready.');
      if (!hasFaceEnrollment(currentEmp)) throw new Error('Secure face enrollment is required before mobile attendance.');
      const quality = await assessBrowserFaceDetection(video);
      if (!quality?.ok) throw new Error(quality?.message || 'Keep one complete face centered inside the oval.');

      const order = randomLivenessOrder();
      const liveness = await performActiveLiveness(video, order, message => setFaceStatus(message));
      if (!liveness.ok) throw new Error(liveness.message);

      const probe = await createFaceDescriptorFromVideo(video, 'mobile-front-camera');
      const match = findBestFaceMatch([currentEmp], probe, FACE_VERIFY_THRESHOLD);
      if (!match || match.employee.id !== currentEmp.id) throw new Error('Face does not match the signed-in employee. Attendance was not recorded.');

      setFaceStatus('Face verified. Capturing secure GPS location…');
      await finishPunch('Camera');
    } catch (error) {
      setBiometricStatus('failed');
      setFaceStatus(error instanceof Error ? error.message : 'Face verification failed.');
    } finally {
      facePunchBusyRef.current = false;
    }
  }, [cameraReady, currentEmp, finishPunch]);

  // Hands-free fallback: three stable centered detections start the same secure
  // path as the manual button. The busy lock prevents duplicate submissions.
  useEffect(() => {
    if (mobileTab !== 'punch' || punchStep !== 'preview' || !cameraReady || !currentEmp || !canSubmitSelectedAction || !punchReason.note.trim() || (selectedAction === 'visit-in' && !punchReason.clientName.trim())) return;
    const timer = window.setInterval(async () => {
      if (facePunchBusyRef.current || !videoRef.current) return;
      try {
        const quality = await assessBrowserFaceDetection(videoRef.current);
        autoFaceStableFramesRef.current = quality?.ok ? autoFaceStableFramesRef.current + 1 : 0;
        if (!quality?.ok) setFaceStatus(quality?.message || 'Center your face inside the oval.');
        if (autoFaceStableFramesRef.current >= 3) {
          autoFaceStableFramesRef.current = 0;
          void handleCameraPunch();
        }
      } catch {
        autoFaceStableFramesRef.current = 0;
      }
    }, 700);
    return () => window.clearInterval(timer);
  }, [cameraReady, canSubmitSelectedAction, currentEmp, handleCameraPunch, mobileTab, punchReason.clientName, punchReason.note, punchStep, selectedAction]);

  const handleApplyLeaveSubmit = async (e: React.SyntheticEvent) => {
    e.preventDefault();
    if (!currentEmp) return;
    if (!leaveForm.startDate || !leaveForm.endDate || leaveForm.endDate < leaveForm.startDate) {
      triggerWaToast('The leave end date cannot be before the start date.');
      return;
    }
    const start = new Date(leaveForm.startDate);
    const end = new Date(leaveForm.endDate);
    const totalDays = Math.max(1, Math.ceil((end.getTime() - start.getTime()) / 86400000) + 1);
    const balanceError = leaveBalanceError({ id: '', employeeId: currentEmp.id, leaveType: leaveForm.leaveType, startDate: leaveForm.startDate, endDate: leaveForm.endDate }, currentEmp, leaves, leaveConfig);
    if (balanceError) { triggerWaToast(balanceError); return; }
    const request: LeaveRequest = {
      id: 'lv-' + Date.now(),
      employeeId: currentEmp.id,
      leaveType: leaveForm.leaveType,
      startDate: leaveForm.startDate,
      endDate: leaveForm.endDate,
      totalDays,
      reason: leaveForm.reason,
      status: 'Pending',
      appliedOn: todayStr
    };
    // Confirmed only after the save succeeded.
    if (await onApplyLeave(request) === false) return;
    triggerWaToast(`📋 Leave request for ${totalDays} day(s) submitted for HR review.`);
    setLeaveForm(p => ({ ...p, reason: '' }));
    setLeaveSheetOpen(false);
  };

  const handleApplyRegularization = async (e: React.SyntheticEvent) => {
    e.preventDefault();
    if (!currentEmp || regSubmitting) return;
    if (regForm.reason.trim().length < 10) { triggerWaToast('Describe what happened (at least 10 characters).'); return; }
    setRegSubmitting(true);
    try {
      // Evidence (gate pass, client sign-off, travel ticket) lets the line manager decide without chasing paper.
      const evidenceIds = regEvidence ? [await uploadEmployeeDocument(currentEmp.id, 'attendance-evidence', regEvidence)] : [];
      // "Sent" only after the server accepted it; on failure the handler has already explained why.
      if (await onAddRegularization(currentEmp.id, regForm.date, regForm.reason, evidenceIds) === false) return;
      triggerWaToast(`📝 Regularization for ${regForm.date} sent to your line manager${evidenceIds.length ? ' with evidence' : ''}.`);
      setRegForm(p => ({ ...p, reason: '' }));
      setRegEvidence(null);
      setRegSheetOpen(false);
    } catch (error) {
      triggerWaToast(error instanceof Error ? error.message : 'Evidence upload failed.');
    } finally {
      setRegSubmitting(false);
    }
  };

  const timeDisplay = currentTime.toLocaleTimeString('en-PK', { hour: '2-digit', minute: '2-digit', hour12: true });
  const dateLong = currentTime.toLocaleDateString('en-PK', { weekday: 'long', day: 'numeric', month: 'long' });
  const firstName = currentEmp?.fullName.split(' ')[0] || loggedInUser?.username || 'Employee';
  const ur = payslipLanguage === 'ur';

  // ── Derived view data (display only) ───────────────────────────────────────
  const startMinutes = minutesOf(todayAttendance?.punchIn);
  const nowMinutes = currentTime.getHours() * 60 + currentTime.getMinutes() + currentTime.getSeconds() / 60;
  let endMinutes = todayAttendance?.punchOut ? minutesOf(todayAttendance.punchOut) : startMinutes !== null ? nowMinutes : null;
  if (startMinutes !== null && endMinutes !== null && endMinutes < startMinutes) endMinutes += 1440;
  const workedMinutes = startMinutes !== null && endMinutes !== null ? Math.max(0, endMinutes - startMinutes) : 0;
  const shift = currentEmp?.shift;
  const shiftStart = minutesOf(shift?.startTime);
  const shiftEnd = minutesOf(shift?.endTime);
  const shiftSpan = shiftStart !== null && shiftEnd !== null ? (shiftEnd > shiftStart ? shiftEnd - shiftStart : shiftEnd + 1440 - shiftStart) : 0;
  const targetMinutes = shiftSpan ? Math.max(60, shiftSpan - (shift?.breakMinutes || 0)) : 480;
  const workedHM = `${Math.floor(workedMinutes / 60)}:${String(Math.floor(workedMinutes % 60)).padStart(2, '0')}`;

  const statusTone: Tone = isWorkdayComplete ? 'sky' : isWorkdayActive ? 'green' : 'slate';
  const statusLabel = isWorkdayComplete ? 'Day finished' : isWorkdayActive ? 'Working' : 'Not started';
  const statusLine = isWorkdayComplete
    ? `Finished at ${clock12(todayAttendance?.punchOut)} · worked ${durationLabel(workedMinutes)}`
    : isWorkdayActive
      ? `Working since ${clock12(todayAttendance?.punchIn)}`
      : 'Your day has not started yet';

  const monthKey = todayStr.slice(0, 7);
  const monthDates = (statuses: AttendanceLog['status'][]) => new Set(myPunches.filter(p => p.date.startsWith(monthKey) && statuses.includes(p.status)).map(p => p.date)).size;
  const monthSummary: Array<{ label: string; value: number; tile: string; num: string }> = [
    { label: 'Present', value: monthDates(['Present', 'Late', 'Half Day']), tile: 'bg-emerald-50 ring-emerald-100 text-emerald-900', num: 'text-emerald-800' },
    { label: 'Late', value: monthDates(['Late']), tile: 'bg-amber-50 ring-amber-100 text-amber-900', num: 'text-amber-800' },
    { label: 'Absent', value: monthDates(['Absent']), tile: 'bg-rose-50 ring-rose-100 text-rose-900', num: 'text-rose-800' },
    { label: 'Leave', value: monthDates(['On Leave']), tile: 'bg-sky-50 ring-sky-100 text-sky-900', num: 'text-sky-800' },
  ];
  const monthName = currentTime.toLocaleDateString('en-PK', { month: 'long', year: 'numeric' });

  const myNotifications = currentEmp
    ? notifications
      .filter(item => !item.targetEmployeeId || item.targetEmployeeId === currentEmp.id)
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
      .slice(0, 5)
    : [];
  const unreadCount = currentEmp ? myNotifications.filter(item => !(item.readBy || []).includes(currentEmp.id)).length : 0;

  // Leave types that matter to this employee (entitled, or already used/requested); same list on Home and Leave.
  const visibleBalances = currentYearBalances.filter(balance => balance.entitled > 0 || balance.taken > 0 || balance.pending > 0);
  const unpaidUsage = leaveUsage.find(item => item.type === 'Unpaid');
  const reasonComplete = Boolean(punchReason.note.trim()) && (selectedAction !== 'visit-in' || Boolean(punchReason.clientName.trim()));
  const punchStepIndex = punchStep === 'done' ? 4
    : punchPhase === 'verify' ? (biometricStatus === 'scanning' && /GPS|location/i.test(faceStatus) ? 3 : 2)
    : canSubmitSelectedAction && reasonComplete ? 1
    : canSubmitSelectedAction ? 1 : 0;

  const goToPunch = (action?: MobileAttendanceAction) => {
    requestedActionRef.current = action ?? null;
    setMobileTab('punch');
  };

  const logoutButton = onLogout ? (
    <button type="button" onClick={onLogout} aria-label="Logout"
      className="m-press flex h-11 items-center gap-1.5 rounded-full bg-white/10 px-3.5 text-[13px] font-semibold text-white ring-1 ring-inset ring-white/30 hover:bg-white/20">
      <LogOut size={16} aria-hidden="true" /><span>Logout</span>
    </button>
  ) : null;

  const primaryBtn = 'm-press flex min-h-[56px] w-full items-center justify-center gap-2.5 rounded-2xl bg-emerald-700 px-4 text-[17px] font-bold text-white shadow-[0_10px_24px_-10px_rgba(4,120,87,0.8)] hover:bg-emerald-800 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-600 disabled:shadow-none';
  const secondaryBtn = 'm-press flex min-h-[52px] w-full items-center justify-center gap-2 rounded-2xl bg-white px-4 text-[15px] font-bold text-emerald-800 ring-[1.5px] ring-inset ring-emerald-700/40 hover:bg-emerald-50 disabled:cursor-not-allowed disabled:text-slate-500 disabled:ring-slate-300';

  // ── Home ───────────────────────────────────────────────────────────────────
  const homeScreen = (
    <div>
      <div className="m-header px-4 pb-24">
        <div className="flex min-h-[56px] items-center gap-3">
          <Initials name={currentEmp?.fullName || loggedInUser?.username || 'Employee'} size={48} />
          <div className="min-w-0 flex-1">
            <p className="text-[13px] font-medium text-emerald-50/90">Assalam-o-Alaikum,</p>
            <h1 className="truncate text-[22px] font-bold leading-tight tracking-tight">{firstName}</h1>
          </div>
          {onChangePassword && (
            <button type="button" onClick={onChangePassword} aria-label="Change password" title="Change password"
              className="m-press flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white/10 text-white ring-1 ring-inset ring-white/30 hover:bg-white/20 sm:hidden">
              <KeyRound size={18} aria-hidden="true" />
            </button>
          )}
          {logoutButton}
        </div>
        {currentEmp && <p className="mt-2 flex items-center gap-1.5 text-[13px] text-emerald-50/90">
          <ShieldCheck size={14} aria-hidden="true" /> <span className="truncate">{currentEmp.fullName} · <span className="m-num">{currentEmp.employeeCode}</span></span>
        </p>}
      </div>

      <div className="-mt-20 space-y-5 px-4 pb-8">
        {!currentEmp && (
          <section className="m-card p-5" role="alert">
            <div className="flex gap-3">
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-amber-100 text-amber-800"><AlertCircle size={22} aria-hidden="true" /></span>
              <div>
                <h3 className="text-[17px] font-bold text-slate-900">Employee account is not linked</h3>
                <p className="mt-1.5 text-[15px] leading-relaxed text-slate-700">
                  This login is not linked to an available employee record. Ask an administrator to open User Management, edit this user, and select the correct employee. Mobile-duty attendance will appear after the link is saved.
                </p>
              </div>
            </div>
          </section>
        )}

        {currentEmp && <>
          {/* Today's status: the card employees touch twice a day */}
          <motion.section initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35 }} className="m-card p-5" aria-labelledby="m-today-status">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p id="m-today-status" className="text-[12px] font-bold uppercase tracking-[0.08em] text-slate-600">Today's Status</p>
                <p className="mt-0.5 truncate text-[15px] font-semibold text-slate-900">{dateLong}</p>
              </div>
              <StatusChip tone={statusTone}>
                <span className={`h-2 w-2 rounded-full ${isWorkdayComplete ? 'bg-sky-600' : isWorkdayActive ? 'bg-emerald-600 animate-pulse' : 'bg-slate-500'}`} aria-hidden="true" />
                {statusLabel}
              </StatusChip>
            </div>

            <div className="mt-4 flex items-center gap-4">
              <ProgressRing value={workedMinutes / targetMinutes} size={124} stroke={11}
                color={isWorkdayComplete ? '#0284c7' : '#059669'}
                label={`${durationLabel(workedMinutes)} worked of ${durationLabel(targetMinutes)} shift`}>
                <span className="m-num text-[28px] font-extrabold leading-none tracking-tight text-slate-900">{workedHM}</span>
                <span className="mt-1 text-[12px] font-medium text-slate-600">hrs today</span>
              </ProgressRing>
              <div className="min-w-0 flex-1 space-y-2.5">
                <div>
                  <p className="text-[12px] font-semibold text-slate-600">Time now</p>
                  <p className="m-num text-[22px] font-bold leading-tight text-slate-900">{timeDisplay}</p>
                </div>
                <p className="flex items-start gap-1.5 text-[13px] leading-snug text-slate-700">
                  <Clock size={15} className="mt-0.5 shrink-0 text-emerald-700" aria-hidden="true" />
                  <span>{statusLine}</span>
                </p>
                <p className="flex items-start gap-1.5 text-[13px] leading-snug text-slate-700">
                  <MapPin size={15} className="mt-0.5 shrink-0 text-emerald-700" aria-hidden="true" />
                  <span>Branch geofence: <span className={todayAttendance?.geofenceStatus === 'inside' ? 'font-semibold text-emerald-800' : todayAttendance?.regularizationRequested ? 'font-semibold text-amber-800' : 'text-slate-700'}>{todayAttendance?.geofenceStatus === 'inside' ? 'Verified in range' : todayAttendance?.regularizationRequested ? 'Manager review' : 'Verified when punching'}</span></span>
                </p>
              </div>
            </div>

            <div className="mt-5 space-y-2.5">
              {activeMobileDuty && nextAction && (
                <button type="button" onClick={() => goToPunch(nextAction)} aria-label={`Mark Attendance: ${actionLabel(nextAction)}`}
                  className={`${primaryBtn} m-halo min-h-[60px] text-[18px]`}>
                  {nextAction === 'workday-in' ? <LogIn size={22} aria-hidden="true" /> : nextAction === 'workday-out' ? <LogOut size={22} aria-hidden="true" /> : <MapPinned size={22} aria-hidden="true" />}
                  {actionLabel(nextAction)}
                </button>
              )}
              {activeMobileDuty && nextAction === 'visit-in' && (
                <button type="button" onClick={() => goToPunch('workday-out')} className={secondaryBtn}>
                  <LogOut size={18} aria-hidden="true" /> Finish Day
                </button>
              )}
              {isWorkdayComplete && (
                <div className="flex items-center gap-2.5 rounded-2xl bg-sky-50 px-4 py-3 text-[15px] font-semibold text-sky-900 ring-1 ring-inset ring-sky-100">
                  <ShieldCheck size={20} aria-hidden="true" /> Day finished. See you tomorrow!
                </div>
              )}
              {!activeMobileDuty && !isWorkdayComplete && (
                <div className="flex items-start gap-2.5 rounded-2xl bg-slate-50 px-4 py-3 text-[13px] leading-snug text-slate-700 ring-1 ring-inset ring-slate-200">
                  <Info size={18} className="mt-0.5 shrink-0 text-slate-600" aria-hidden="true" />
                  <span>Mark attendance at your workplace terminal. Phone attendance opens here when your manager assigns mobile duty.</span>
                </div>
              )}
            </div>
          </motion.section>

          {activeMobileDuty && (
            <section className="m-card overflow-hidden" aria-label="Assigned mobile duty">
              <div className="flex gap-3 border-l-[5px] border-indigo-600 p-4">
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-indigo-100 text-indigo-800"><Briefcase size={20} aria-hidden="true" /></span>
                <div className="min-w-0 text-[13px] leading-relaxed text-slate-700">
                  <p className="text-[15px] font-bold text-slate-900">Assigned Mobile Duty: {activeMobileDuty.dutyType}</p>
                  <p className="m-num">Valid {activeMobileDuty.validFrom} to {activeMobileDuty.validTo}</p>
                  {activeMobileDuty.assignedLocation && <p>Location: <span className="font-semibold text-slate-900">{activeMobileDuty.assignedLocation}</span></p>}
                  {activeMobileDuty.instructions && <p className="mt-1 text-slate-800">{activeMobileDuty.instructions}</p>}
                  <p className="mt-1 text-slate-600">Assigned by {activeMobileDuty.assignedByName}</p>
                </div>
              </div>
            </section>
          )}

          {/* This month */}
          <section aria-label="This month">
            <SectionHeader title="This month" action={<span className="text-[13px] font-medium text-slate-600">{monthName}</span>} />
            <div className="mt-2.5 grid grid-cols-4 gap-2">
              {monthSummary.map(item => (
                <div key={item.label} className={`rounded-2xl px-1 py-3 text-center ring-1 ring-inset ${item.tile}`}>
                  <div className={`m-num text-[24px] font-extrabold leading-none ${item.num}`}>{item.value}</div>
                  <div className="mt-1.5 text-[12px] font-semibold">{item.label}</div>
                </div>
              ))}
            </div>
          </section>

          {/* Leave */}
          <section aria-label="Leave">
            <SectionHeader title="Leave balance" action={
              <button type="button" onClick={() => setMobileTab('leave')} className="m-press flex min-h-[44px] items-center gap-0.5 rounded-full px-2 text-[13px] font-bold text-emerald-800 hover:bg-emerald-50">
                Apply <ChevronRight size={16} aria-hidden="true" />
              </button>
            } />
            <div className="m-card mt-2 p-4">
              <div className="grid grid-cols-2 gap-2">
                <div className="rounded-2xl bg-emerald-50 px-3 py-2.5 ring-1 ring-inset ring-emerald-100">
                  <div className="text-[12px] font-semibold text-emerald-900">Leave used</div>
                  <div className="m-num text-[20px] font-bold text-emerald-800">{approvedLeaveDays} <span className="text-[13px] font-semibold">day{approvedLeaveDays === 1 ? '' : 's'}</span></div>
                  <div className="text-[12px] text-emerald-900/80">{leaveYear} approved</div>
                </div>
                <div className="rounded-2xl bg-amber-50 px-3 py-2.5 ring-1 ring-inset ring-amber-100">
                  <div className="text-[12px] font-semibold text-amber-900">Leave pending</div>
                  <div className="m-num text-[20px] font-bold text-amber-800">{pendingLeaveDays} <span className="text-[13px] font-semibold">day{pendingLeaveDays === 1 ? '' : 's'}</span></div>
                  <div className="text-[12px] text-amber-900/80">{pendingLeaveDays ? 'Awaiting review' : 'No pending request'}</div>
                </div>
              </div>
              {visibleBalances.length > 0 && (
                <ul className="mt-3 flex flex-wrap gap-2" aria-label="Days left by leave type">
                  {visibleBalances.map(balance => (
                    <li key={balance.type} className="flex min-h-[36px] items-center gap-1.5 rounded-full bg-slate-50 px-3 text-[13px] ring-1 ring-inset ring-slate-200">
                      <span className="font-semibold text-slate-800">{balance.type}</span>
                      <span className="m-num font-bold text-emerald-800">{balance.remaining}</span>
                      <span className="text-slate-600">left</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>

          {/* Latest payslip */}
          {myPayslip && (
            <section aria-label="Latest payslip">
              <SectionHeader title="Latest payslip" />
              <button type="button" onClick={() => { setSelectedPayslipId(myPayslip.id); setMobileTab('payslips'); }}
                className="m-card m-press mt-2 flex w-full items-center gap-3.5 p-4 text-left">
                <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-emerald-100 text-emerald-800"><Wallet size={22} aria-hidden="true" /></span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[13px] font-medium text-slate-600">{payslipPeriod} · Net pay</span>
                  <span className="m-num block text-[22px] font-extrabold leading-tight text-slate-900">PKR {myPayslip.netSalary.toLocaleString()}</span>
                </span>
                <span className="flex min-h-[40px] items-center gap-0.5 rounded-full bg-emerald-700 px-3.5 text-[13px] font-bold text-white">View <ChevronRight size={15} aria-hidden="true" /></span>
              </button>
            </section>
          )}

          {/* Notifications: leave decisions, salary payments and company notices addressed to this employee (or everyone) */}
          {myNotifications.length > 0 && (
            <section aria-label="Notifications">
              <div className="flex items-center justify-between gap-2 px-1">
                <h2 className="text-[17px] font-bold tracking-tight text-slate-900">Notifications</h2>
                {unreadCount > 0 && <StatusChip tone="green">{unreadCount} new</StatusChip>}
              </div>
              <ul className="m-card mt-2 divide-y divide-slate-100 overflow-hidden">
                {myNotifications.map(item => {
                  const unread = !(item.readBy || []).includes(currentEmp.id);
                  return (
                    <li key={item.id}>
                      <button type="button" onClick={() => unread && onMarkNotificationRead?.(item.id)}
                        aria-label={unread ? `${item.title} (unread, tap to mark as read)` : item.title}
                        className={`flex w-full gap-3 px-4 py-3.5 text-left transition-colors ${unread ? 'bg-emerald-50/70 hover:bg-emerald-50' : 'hover:bg-slate-50'}`}>
                        <span className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${unread ? 'bg-emerald-700 text-white' : 'bg-slate-100 text-slate-600'}`}><Bell size={16} aria-hidden="true" /></span>
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-1.5 text-[15px] font-bold text-slate-900">{unread && <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-600" aria-hidden="true" />}{item.title}</span>
                          <span className="mt-0.5 block text-[13px] leading-snug text-slate-700">{item.message}</span>
                          {item.messageUrdu && <span dir="rtl" className="mt-1 block text-[14px] text-slate-700">{item.messageUrdu}</span>}
                          <span className="m-num mt-1 block text-[12px] text-slate-500">{String(item.createdAt).slice(0, 10)}</span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
        </>}
      </div>
    </div>
  );

  // ── Attendance (punch) ───────────────────────────────────────────────────────
  const actionTile = (action: MobileAttendanceAction, label: string, hint: string, Icon: typeof LogIn, disabled: boolean, accent: 'emerald' | 'indigo') => {
    const active = selectedAction === action;
    const activeCls = accent === 'emerald' ? 'bg-emerald-700 text-white ring-emerald-700 shadow-[0_8px_18px_-10px_rgba(4,120,87,0.9)]' : 'bg-indigo-700 text-white ring-indigo-700 shadow-[0_8px_18px_-10px_rgba(67,56,202,0.9)]';
    return (
      <button type="button" aria-label={label} aria-pressed={active} disabled={disabled} onClick={() => setSelectedAction(action)}
        className={`m-press flex min-h-[64px] items-center gap-2.5 rounded-2xl px-3 text-left ring-[1.5px] ring-inset transition-colors disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-500 disabled:ring-slate-200 ${active ? activeCls : 'bg-white text-slate-900 ring-slate-200 hover:ring-slate-300'}`}>
        <Icon size={20} aria-hidden="true" className="shrink-0" />
        <span className="min-w-0">
          <span className="block text-[15px] font-bold leading-tight">{label}</span>
          <span className={`block truncate text-[12px] ${active ? 'text-white/85' : 'text-slate-600'}`}>{hint}</span>
        </span>
      </button>
    );
  };

  const ovalTone = biometricStatus === 'failed' ? 'border-rose-400' : biometricStatus === 'scanning' ? 'border-amber-300' : 'border-emerald-300';

  const gpsPill = liveGps.state === 'fix' && liveGps.accuracy !== undefined
    ? (liveGps.accuracy <= 100
      ? { text: `GPS ±${Math.round(liveGps.accuracy)} m`, cls: 'bg-emerald-500/90 text-emerald-950' }
      : { text: `GPS weak ±${Math.round(liveGps.accuracy)} m`, cls: 'bg-amber-300/95 text-amber-950' })
    : liveGps.state === 'unavailable'
      ? { text: 'GPS off', cls: 'bg-rose-600/90 text-white' }
      : { text: 'Finding GPS…', cls: 'bg-black/60 text-emerald-100' };

  const missingForContinue = !canSubmitSelectedAction
    ? (isWorkdayComplete ? 'Today’s workday is complete.' : 'Choose an available action.')
    : selectedAction === 'visit-in' && !punchReason.clientName.trim() ? 'Enter the client or field location name.'
    : !punchReason.note.trim() ? 'Enter the business reason to continue.' : '';

  const stickyFooter = 'sticky bottom-0 z-20 mt-2 space-y-2 border-t border-slate-200/80 bg-[#f4f7f6]/95 px-4 pb-3 pt-3 backdrop-blur';

  const punchScreen = (
    <div className="flex min-h-full flex-col">
      <AppBar title="Attendance" subtitle={`${actionLabel(selectedAction)} · ${currentEmp?.fullName || ''}`} right={logoutButton}>
        <Stepper steps={['Action', 'Details', 'Verify', 'Location', 'Done']} current={punchStepIndex} />
      </AppBar>

      {punchStep === 'preview' && punchPhase === 'choose' && (
        <>
          <div className="flex-1 space-y-4 px-4 pb-4 pt-4">
            <section className="m-card p-4" aria-label="Choose action">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-[15px] font-bold text-slate-900">Workday Attendance</h2>
                  <p className="text-[12px] text-slate-600">One Start Day and Finish Day per date</p>
                </div>
                <StatusChip tone={isWorkdayComplete ? 'sky' : isWorkdayActive ? 'green' : 'slate'}>{isWorkdayComplete ? 'Completed' : isWorkdayActive ? 'Active' : 'Not started'}</StatusChip>
              </div>
              <div className="mt-3 grid grid-cols-2 gap-2.5">
                {actionTile('workday-in', 'Start Day', todayAttendance?.punchIn ? `At ${clock12(todayAttendance.punchIn)}` : 'Begin your shift', LogIn, Boolean(todayAttendance?.punchIn), 'emerald')}
                {actionTile('workday-out', 'Finish Day', todayAttendance?.punchOut ? `At ${clock12(todayAttendance.punchOut)}` : 'End your shift', LogOut, !isWorkdayActive || Boolean(activeVisit), 'emerald')}
              </div>
              <div className="mt-4 flex items-center justify-between gap-2 border-t border-slate-100 pt-3.5">
                <div>
                  <h2 className="text-[15px] font-bold text-slate-900">Client &amp; Field Visits</h2>
                  <p className="text-[12px] text-slate-600">Repeat for every client visited today</p>
                </div>
                <StatusChip tone={activeVisit ? 'indigo' : 'slate'}>{activeVisit ? `At ${activeVisit.clientName}` : `${todayAttendance?.fieldVisits?.length || 0} visit(s)`}</StatusChip>
              </div>
              <div className="mt-3 grid grid-cols-2 gap-2.5">
                {actionTile('visit-in', 'Check In', 'Arrive at client', MapPinned, !authorizationAllowsVisits || !isWorkdayActive || Boolean(activeVisit), 'indigo')}
                {actionTile('visit-out', 'Check Out', activeVisit ? `Leave ${activeVisit.clientName}` : 'Leave client', MapPin, !authorizationAllowsVisits || !activeVisit, 'indigo')}
              </div>
            </section>

            {isWorkdayComplete ? (
              <div className="flex items-start gap-2.5 rounded-2xl bg-sky-50 p-4 text-[13px] font-medium text-sky-900 ring-1 ring-inset ring-sky-100">
                <ShieldCheck size={18} className="mt-0.5 shrink-0" aria-hidden="true" />
                Today’s workday is complete. No further attendance or visit actions are available.
              </div>
            ) : (
              <section className="m-card space-y-3 p-4" aria-label="Required mobile reason">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-[15px] font-bold text-slate-900">Required mobile reason</h2>
                  {activeMobileDuty && <StatusChip tone="indigo">{activeMobileDuty.dutyType}</StatusChip>}
                </div>
                {selectedAction === 'visit-in' && (
                  <label className="block">
                    <span className="m-label">Client or field location name<MobileRequiredMark /></span>
                    <input aria-required="true" value={punchReason.clientName} onChange={e => setPunchReason(p => ({ ...p, clientName: e.target.value }))} placeholder="e.g. client name or site" className="m-field" />
                  </label>
                )}
                {selectedAction === 'visit-out' && activeVisit && (
                  <div className="rounded-2xl bg-indigo-50 px-4 py-3 text-[13px] text-indigo-900 ring-1 ring-inset ring-indigo-100">Checking out from: <strong>{activeVisit.clientName}</strong></div>
                )}
                <label className="block">
                  <span className="m-label">Business reason<MobileRequiredMark /></span>
                  <textarea aria-required="true" value={punchReason.note} onChange={e => setPunchReason(p => ({ ...p, note: e.target.value }))} rows={2} placeholder="Instructions, client purpose or completion details" className="m-field resize-none" />
                </label>
              </section>
            )}

            <button type="button" onClick={() => setRegSheetOpen(true)} aria-haspopup="dialog"
              className="m-card m-press flex min-h-[64px] w-full items-center gap-3 p-4 text-left">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-amber-100 text-amber-800"><FileWarning size={19} aria-hidden="true" /></span>
              <span className="min-w-0 flex-1">
                <span className="block text-[15px] font-bold text-slate-900">Missed Punch? Regularize</span>
                <span className="block text-[12px] text-slate-600">Ask your line manager to correct a day</span>
              </span>
              <ChevronRight size={18} className="text-slate-500" aria-hidden="true" />
            </button>
          </div>

          <div className={stickyFooter}>
            {missingForContinue && <p className="text-center text-[13px] text-slate-600">{missingForContinue}</p>}
            <button type="button" disabled={Boolean(missingForContinue)} onClick={() => { setBiometricStatus('idle'); setFaceStatus('Center your face inside the oval.'); setPunchPhase('verify'); }} className={primaryBtn}>
              Continue to verification <ChevronRight size={20} aria-hidden="true" />
            </button>
          </div>
        </>
      )}

      {punchStep === 'preview' && punchPhase === 'verify' && (
        <>
          <div className="flex-1 space-y-3 px-4 pb-4 pt-4">
            {/* Completed steps, collapsed */}
            <section className="m-card flex items-center gap-3 p-3.5" aria-label="Selected action">
              <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl ${selectedAction.startsWith('visit') ? 'bg-indigo-100 text-indigo-800' : 'bg-emerald-100 text-emerald-800'}`}>
                {selectedAction === 'workday-in' ? <LogIn size={19} aria-hidden="true" /> : selectedAction === 'workday-out' ? <LogOut size={19} aria-hidden="true" /> : <MapPinned size={19} aria-hidden="true" />}
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-[15px] font-bold text-slate-900">{actionLabel(selectedAction)}{selectedAction === 'visit-in' && punchReason.clientName.trim() ? ` · ${punchReason.clientName.trim()}` : selectedAction === 'visit-out' && activeVisit ? ` · ${activeVisit.clientName}` : ''}</p>
                <p className="truncate text-[13px] text-slate-600">{punchReason.note}</p>
              </div>
              <button type="button" disabled={biometricStatus === 'scanning'} onClick={() => setPunchPhase('choose')}
                className="m-press min-h-[44px] shrink-0 rounded-full px-3 text-[13px] font-bold text-emerald-800 hover:bg-emerald-50 disabled:text-slate-400">Change</button>
            </section>

            <section aria-label="Face verification">
              <div className="relative aspect-[4/5] max-h-[56vh] w-full overflow-hidden rounded-[24px] bg-slate-950 shadow-[0_14px_30px_-16px_rgba(2,20,18,0.9)]">
                {cameraError ? (
                  <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-8 text-center">
                    <span className="flex h-14 w-14 items-center justify-center rounded-full bg-white/10 text-slate-200"><CameraOff size={26} aria-hidden="true" /></span>
                    <p className="text-[15px] font-semibold text-white">Camera unavailable</p>
                    <p className="text-[13px] leading-snug text-slate-300">{cameraError}</p>
                  </div>
                ) : (
                  <>
                    <video ref={videoRef} autoPlay playsInline muted className="absolute inset-0 h-full w-full -scale-x-100 object-cover" />
                    {cameraReady && (
                      <div className="pointer-events-none absolute inset-0 flex items-center justify-center" aria-hidden="true">
                        <div className={`relative h-[68%] w-[64%] overflow-hidden rounded-[50%] border-[3px] shadow-[0_0_0_9999px_rgba(2,20,18,0.55)] transition-colors duration-300 ${ovalTone}`}>
                          {biometricStatus === 'scanning' && <span className="m-scanline absolute left-[6%] right-[6%] h-0.5 rounded-full bg-amber-300 shadow-[0_0_12px_2px_rgba(252,211,77,0.7)]" />}
                        </div>
                      </div>
                    )}
                    {!cameraReady && (
                      <div className="absolute inset-0 flex items-center justify-center">
                        <span className="flex items-center gap-2 rounded-full bg-white/10 px-4 py-2 text-[13px] font-medium text-slate-100"><LoaderCircle size={16} className="animate-spin" aria-hidden="true" /> Starting camera…</span>
                      </div>
                    )}
                  </>
                )}
                {!cameraError && (
                  <div className="absolute left-3 right-3 top-3 flex justify-center">
                    <span role="status" aria-live="polite" className={`flex max-w-full items-center gap-1.5 rounded-full px-3.5 py-2 text-[13px] font-semibold shadow-lg backdrop-blur ${biometricStatus === 'failed' ? 'bg-rose-600/90 text-white' : biometricStatus === 'scanning' ? 'bg-amber-300/95 text-amber-950' : 'bg-black/55 text-white'}`}>
                      {biometricStatus === 'scanning' ? <LoaderCircle size={15} className="shrink-0 animate-spin" aria-hidden="true" /> : biometricStatus === 'failed' ? <AlertCircle size={15} className="shrink-0" aria-hidden="true" /> : <ScanFace size={15} className="shrink-0" aria-hidden="true" />}
                      <span className="truncate">{biometricStatus === 'failed' ? 'Not recorded — see below' : faceStatus}</span>
                    </span>
                  </div>
                )}
                <div className="absolute bottom-3 left-3 right-3 flex items-center justify-between gap-2 text-[12px] font-semibold">
                  <span className="m-num rounded-full bg-black/60 px-3 py-1.5 text-white">{timeDisplay}</span>
                  <span role="status" aria-label={`Location: ${gpsPill.text}`} className={`m-num flex items-center gap-1 rounded-full px-3 py-1.5 ${gpsPill.cls}`}>
                    {liveGps.state === 'acquiring' ? <LoaderCircle size={13} className="animate-spin" aria-hidden="true" /> : <MapPin size={13} aria-hidden="true" />} {gpsPill.text}
                  </span>
                </div>
              </div>
              <canvas ref={canvasRef} className="hidden" />
            </section>

            {biometricStatus === 'failed' && (
              <div role="alert" className="flex items-start gap-3 rounded-2xl bg-rose-50 p-4 ring-1 ring-inset ring-rose-200">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-rose-600 text-white"><X size={18} aria-hidden="true" /></span>
                <div className="text-[13px] leading-snug text-rose-900">
                  <p className="text-[15px] font-bold">Attendance not recorded</p>
                  <p className="mt-0.5">{faceStatus}</p>
                </div>
              </div>
            )}

            <p className="flex items-start gap-2 rounded-2xl bg-white px-4 py-3 text-[13px] leading-snug text-slate-700 ring-1 ring-inset ring-slate-200">
              <MapPin size={16} className="mt-0.5 shrink-0 text-emerald-700" aria-hidden="true" />
              Fresh high-accuracy GPS (within 100 m) is required and sent with the punch
            </p>
          </div>

          <div className={stickyFooter}>
            <button type="button" onClick={handleCameraPunch} disabled={biometricStatus === 'scanning' || !canSubmitSelectedAction} className={primaryBtn}>
              {biometricStatus === 'scanning' ? <LoaderCircle size={20} className="animate-spin" aria-hidden="true" /> : <Camera size={20} aria-hidden="true" />}
              Verify Face &amp; {actionLabel(selectedAction)}
            </button>
            {biometricSupported ? (
              <button type="button" onClick={handleBiometricPunch} disabled={biometricStatus === 'scanning' || !canSubmitSelectedAction} className={secondaryBtn}>
                <Fingerprint size={20} aria-hidden="true" />
                {biometricCredentialIds.get(getBiometricCredKey(currentEmp?.id || '')) ? 'Verify Biometric & Punch' : 'Register Biometric & Punch'}
              </button>
            ) : <p className="text-center text-[12px] text-slate-600">TouchID/FaceID/Windows Hello not available on this device</p>}
          </div>
        </>
      )}

      {punchStep === 'done' && (
        <motion.div initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} className="space-y-4 px-4 pb-8 pt-6">
          <div className="text-center">
            <SuccessCheck />
            <h2 className="mt-4 text-[22px] font-bold text-slate-900">Attendance Recorded!</h2>
            <p className="mt-1 text-[15px] text-slate-700">{completedAction ? `${actionLabel(completedAction)} logged` : 'Mobile action logged'}</p>
            {completedAt && <p className="m-num mt-2 text-[34px] font-extrabold tracking-tight text-emerald-800">{clock12(completedAt)}</p>}
          </div>

          {completedMethod === 'Biometric' ? (
            <div className="m-card flex items-center gap-3 p-4 text-[13px] text-slate-700">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-emerald-800"><Fingerprint size={20} aria-hidden="true" /></span>
              <span className="flex-1">Identity verified by this phone's fingerprint / screen lock</span>
              <StatusChip tone="green">✓ Saved</StatusChip>
            </div>
          ) : capturedPhoto ? (
            <figure className="m-card overflow-hidden">
              <img src={capturedPhoto} alt="Attendance selfie" className="aspect-[4/3] w-full -scale-x-100 object-cover" />
              <figcaption className="flex items-center justify-between gap-2 px-4 py-3 text-[13px] text-slate-700">
                <span>Identity verified by face + active liveness</span>
                <StatusChip tone="green">✓ Saved</StatusChip>
              </figcaption>
            </figure>
          ) : (
            <div className="m-card p-4 text-center text-[13px] text-slate-600">Camera not available — attendance still recorded</div>
          )}

          <dl className="m-card divide-y divide-slate-100 px-4 text-[15px]">
            <div className="flex min-h-[48px] items-center justify-between gap-3 py-2"><dt className="text-slate-600">Time</dt><dd className="m-num font-semibold text-slate-900">{completedAt ? clock12(completedAt) : timeDisplay}</dd></div>
            <div className="flex min-h-[48px] items-center justify-between gap-3 py-2"><dt className="text-slate-600">Method/GPS</dt><dd className="font-semibold text-emerald-800">{punchMethod} / Mobile GPS</dd></div>
            {gpsCoords && (
              <div className="flex min-h-[48px] items-center justify-between gap-3 py-2">
                <dt className="text-slate-600">GPS</dt>
                <dd className="max-w-[70%] text-right text-[13px] text-slate-800">
                  {gpsCoords.address || <span className="m-num">{`${gpsCoords.lat.toFixed(4)}°, ${gpsCoords.lon.toFixed(4)}°`}</span>}
                  {gpsCoords.accuracy !== undefined && <span className="m-num ml-1.5 inline-flex rounded-full bg-emerald-100 px-2 py-0.5 text-[12px] font-semibold text-emerald-800">±{Math.round(gpsCoords.accuracy)} m</span>}
                </dd>
              </div>
            )}
            <div className="flex min-h-[48px] items-center justify-between gap-3 py-2"><dt className="text-slate-600">Employee</dt><dd className="font-semibold text-slate-900">{currentEmp?.fullName}</dd></div>
          </dl>

          <button type="button" onClick={() => { if (nextAction) { setSelectedAction(nextAction); setPunchPhase('choose'); setPunchStep('preview'); } else setMobileTab('home'); setBiometricStatus('idle'); setCapturedPhoto(null); setPunchReason(p => ({ ...p, note: '', clientName: '' })); }}
            className={nextAction ? primaryBtn : secondaryBtn}>
            {nextAction ? 'Record Next Action' : 'Back to Home'}
          </button>
        </motion.div>
      )}
    </div>
  );

  const regularizationSheet = (
    <BottomSheet open={regSheetOpen} onClose={() => setRegSheetOpen(false)} titleId="m-regularize" title="Missed Punch? Regularize"
      subtitle="Ask your line manager to correct a day" backdropLabel="Close regularization form">
      <form onSubmit={handleApplyRegularization} className="mt-4 space-y-4">
        <MobileRequiredNote />
        <label className="block">
          <span className="m-label">Date of missed punch<MobileRequiredMark /></span>
          <DateField value={regForm.date} required aria-label="Date of missed punch"
            onChange={e => setRegForm(p => ({ ...p, date: e.target.value }))} className="m-field" />
        </label>
        <label className="block">
          <span className="m-label">Reason (at least 10 characters)<MobileRequiredMark /></span>
          <textarea aria-label="Reason for missing punch" value={regForm.reason} required
            onChange={e => setRegForm(p => ({ ...p, reason: e.target.value }))}
            placeholder="What happened? e.g. card reader fault at the gate" rows={3} className="m-field resize-none" />
        </label>
        <label className="block">
          <span className="m-label">Evidence (optional: gate pass, client sign-off, ticket — PDF/JPG/PNG, max 10 MB)</span>
          <span className="flex min-h-[48px] items-center gap-2 rounded-[14px] border-[1.5px] border-dashed border-slate-300 bg-slate-50 px-3 text-[13px] text-slate-700">
            <Paperclip size={16} className="shrink-0 text-slate-600" aria-hidden="true" />
            <input type="file" accept="application/pdf,image/jpeg,image/png" onChange={e => setRegEvidence(e.target.files?.[0] || null)}
              className="block w-full text-[13px] text-slate-700 file:mr-2 file:min-h-[36px] file:rounded-full file:border-0 file:bg-slate-800 file:px-3 file:text-[13px] file:font-semibold file:text-white" />
          </span>
        </label>
        <button type="submit" disabled={regSubmitting} className={primaryBtn}>
          {regSubmitting && <LoaderCircle size={18} className="animate-spin" aria-hidden="true" />}
          {regSubmitting ? 'Uploading…' : 'File Regularization'}
        </button>
      </form>
    </BottomSheet>
  );

  // ── Leave ──────────────────────────────────────────────────────────────────
  const leaveScreen = (
    <div>
      <AppBar title="Leave" subtitle={`My leave summary · ${leaveYear}`} right={logoutButton} />
      <div className="space-y-5 px-4 pb-28 pt-4">
        <section aria-label="My leave summary">
          <SectionHeader title="My leave summary" action={<span className="m-num text-[13px] font-medium text-slate-600">{leaveYear}</span>} />
          <div className="mt-2.5 grid grid-cols-2 gap-2.5">
            {visibleBalances.map(balance => {
              const ringColor = LEAVE_RING_COLORS[balance.type] || '#0f766e';
              return (
                <div key={balance.type} className="m-card flex items-center gap-3 p-3.5">
                  <ProgressRing value={balance.entitled ? balance.remaining / balance.entitled : 0} size={60} stroke={6} color={ringColor}
                    label={`${balance.remaining} of ${balance.entitled} ${balance.type} days left`}>
                    <span className="m-num text-[17px] font-extrabold leading-none text-slate-900">{balance.remaining}</span>
                    <span className="text-[10px] font-semibold leading-tight text-slate-600">left</span>
                  </ProgressRing>
                  <div className="min-w-0">
                    <div className="text-[15px] font-bold text-slate-900">{balance.type}</div>
                    <div className="m-num text-[12px] font-semibold text-emerald-800">{balance.remaining} left of {balance.entitled}</div>
                    <div className="m-num text-[12px] text-slate-600">{balance.taken} approved</div>
                    {balance.pending > 0 && <div className="m-num text-[12px] font-semibold text-amber-800">{balance.pending} pending</div>}
                  </div>
                </div>
              );
            })}
            {unpaidUsage && (
              <div className="m-card flex items-center gap-3 p-3.5">
                <span className="flex h-[60px] w-[60px] shrink-0 items-center justify-center rounded-full bg-slate-100 text-slate-600 ring-[6px] ring-inset ring-slate-200"><CalendarDays size={22} aria-hidden="true" /></span>
                <div className="min-w-0">
                  <div className="text-[15px] font-bold text-slate-900">Unpaid</div>
                  <div className="text-[12px] text-slate-600">No yearly limit</div>
                  <div className="m-num text-[12px] text-slate-600">{unpaidUsage.approved} approved</div>
                  {unpaidUsage.pending > 0 && <div className="m-num text-[12px] font-semibold text-amber-800">{unpaidUsage.pending} pending</div>}
                </div>
              </div>
            )}
          </div>
        </section>

        <button type="button" onClick={() => setLeaveSheetOpen(true)} className={primaryBtn} aria-haspopup="dialog">
          <Plus size={22} aria-hidden="true" /> Apply for leave
        </button>

        <section aria-label="Leave history">
          <SectionHeader title="History" />
          {myLeaveRequests.length ? (
            <ul className="m-card mt-2 divide-y divide-slate-100 overflow-hidden">
              {myLeaveRequests.map(leave => (
                <li key={leave.id} className="flex items-start gap-3 px-4 py-3.5">
                  <span className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-slate-100 text-slate-700"><CalendarDays size={18} aria-hidden="true" /></span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[15px] font-bold text-slate-900">{leave.leaveType}</span>
                      <StatusChip tone={leaveStatusTone(leave.status)}>{leave.status}</StatusChip>
                    </div>
                    <div className="m-num mt-0.5 text-[13px] text-slate-700">{leave.startDate}{leave.endDate !== leave.startDate ? ` → ${leave.endDate}` : ''} · {leave.totalDays}d</div>
                    {leave.reason && <div className="mt-0.5 truncate text-[13px] text-slate-600">{leave.reason}</div>}
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <div className="m-card mt-2 flex flex-col items-center px-6 py-8 text-center">
              <EmptyIllustration kind="leave" />
              <p className="mt-2 text-[15px] font-semibold text-slate-900">No leave requests this year</p>
              <p className="mt-1 text-[13px] text-slate-600">Tap “Apply for leave” to send one to HR.</p>
            </div>
          )}
        </section>

        <div className="flex items-start gap-3 rounded-2xl bg-indigo-50 p-4 text-[13px] leading-snug text-indigo-950 ring-1 ring-inset ring-indigo-100">
          <ShieldCheck size={18} className="mt-0.5 shrink-0 text-indigo-700" aria-hidden="true" />
          <div><p className="font-bold">Policy Note</p>Hajj, maternity, and paternity leaves require paper documentation submitted to HR office. Auto-approval is not available for these categories.</div>
        </div>
      </div>
    </div>
  );

  const leaveSheet = (
    <BottomSheet open={leaveSheetOpen} onClose={() => setLeaveSheetOpen(false)} titleId="m-leave-sheet-title" title="Apply Leave"
      subtitle="Submit a leave request for HR approval" backdropLabel="Close leave form">
            <form onSubmit={handleApplyLeaveSubmit} className="mt-4 space-y-4">
              <MobileRequiredNote />
              <label className="block">
                <span className="m-label">Leave Type</span>
                <select aria-label="Leave type" value={leaveForm.leaveType}
                  onChange={e => setLeaveForm(p => ({ ...p, leaveType: e.target.value as typeof p.leaveType }))} className="m-field">
                  <option value="Casual">Casual Leave (Paid)</option>
                  <option value="Sick">Sick / Medical Leave (Paid)</option>
                  <option value="Annual">Annual Vacation (Paid)</option>
                  <option value="Unpaid">Unpaid Leave</option>
                </select>
              </label>
              {(() => {
                const balance = currentYearBalances.find(b => b.type === leaveForm.leaveType);
                return balance ? <p className="m-num -mt-2 text-[13px] text-emerald-800">{balance.remaining} of {balance.entitled} {balance.type.toLowerCase()} days left this year</p> : null;
              })()}
              <div className="grid grid-cols-2 gap-3">
                <label className="block">
                  <span className="m-label">From<MobileRequiredMark /></span>
                  <DateField aria-label="Leave start date" required value={leaveForm.startDate}
                    onChange={e => setLeaveForm(p => ({ ...p, startDate: e.target.value }))} className="m-field" />
                </label>
                <label className="block">
                  <span className="m-label">To<MobileRequiredMark /></span>
                  <DateField aria-label="Leave end date" required value={leaveForm.endDate} min={leaveForm.startDate || undefined}
                    onChange={e => setLeaveForm(p => ({ ...p, endDate: e.target.value }))} className="m-field" />
                </label>
              </div>
              <label className="block">
                <span className="m-label">Reason<MobileRequiredMark /></span>
                <textarea aria-label="Leave reason" required value={leaveForm.reason}
                  onChange={e => setLeaveForm(p => ({ ...p, reason: e.target.value }))}
                  rows={3} placeholder="Describe your reason..." className="m-field resize-none" />
              </label>
              <button type="submit" disabled={!leaveForm.reason.trim()} className={primaryBtn}>Submit Leave Request</button>
            </form>
    </BottomSheet>
  );

  // ── Payslips ───────────────────────────────────────────────────────────────
  const languageSwitch = (
    <div role="group" aria-label="Payslip language" className="grid grid-cols-2 rounded-full bg-white/10 p-1 ring-1 ring-inset ring-white/25">
      {([['en', 'English'], ['ur', 'اردو']] as const).map(([code, label]) => (
        <button key={code} type="button" aria-pressed={payslipLanguage === code} onClick={() => setPayslipLanguage(code)} lang={code}
          className={`m-press min-h-[40px] rounded-full px-3.5 text-[13px] font-bold transition-colors ${payslipLanguage === code ? 'bg-white text-emerald-900 shadow' : 'text-white hover:bg-white/10'}`}>
          {label}
        </button>
      ))}
    </div>
  );

  // Share sheet (Android / supporting browsers): the same PDF the Download button saves.
  const canSharePdf = typeof navigator !== 'undefined' && typeof navigator.canShare === 'function'
    && navigator.canShare({ files: [new File([new Uint8Array(1)], 'probe.pdf', { type: 'application/pdf' })] });
  const sharePayslip = async (payslip: Payslip) => {
    const name = `payslip-${payslip.periodYear}-${String(payslip.periodMonth).padStart(2, '0')}-${payslip.employeeCode}.pdf`;
    const file = new File([payslipPdfBytes(payslip, 'Employer')], name, { type: 'application/pdf' });
    try { await navigator.share({ files: [file], title: `Payslip ${periodLabel(payslip)}` }); }
    catch (error) { if ((error as Error)?.name !== 'AbortError') triggerWaToast('Sharing is not available. Use Download PDF instead.'); }
  };

  const payslipScreen = (
    <div>
      <AppBar title={<span className={ur ? 'm-urdu' : undefined} dir={ur ? 'rtl' : undefined}>{ur ? 'میری تنخواہ کی پرچیاں' : 'My Payslips'}</span>}
        subtitle={`Private salary history — ${currentEmp?.fullName || ''}`} right={logoutButton}>
        {languageSwitch}
      </AppBar>
      <div className="space-y-4 px-4 pb-8 pt-4">
        {selectedPayslip ? (
          <>
            {myPayslips.length > 1 && (
              <section aria-label="Choose pay period">
                <p className="px-1 text-[13px] font-semibold text-slate-700">Choose pay period</p>
                <div className="m-scroll -mx-4 mt-2 flex snap-x gap-2.5 overflow-x-auto px-4 pb-1">
                  {myPayslips.map(payslip => {
                    const active = payslip.id === selectedPayslip.id;
                    return (
                      <button key={payslip.id} type="button" aria-pressed={active} onClick={() => setSelectedPayslipId(payslip.id)}
                        className={`m-press min-h-[64px] w-[128px] shrink-0 snap-start rounded-2xl px-3.5 py-2.5 text-left ring-[1.5px] ring-inset transition-colors ${active ? 'bg-emerald-800 text-white ring-emerald-800 shadow-[0_8px_18px_-10px_rgba(4,120,87,0.9)]' : 'bg-white text-slate-900 ring-slate-200 hover:ring-slate-300'}`}>
                        <span className="block text-[13px] font-bold">{periodLabel(payslip, 'short')}</span>
                        <span className={`m-num block text-[12px] ${active ? 'text-emerald-100' : 'text-slate-600'}`}>PKR {payslip.netSalary.toLocaleString()}</span>
                      </button>
                    );
                  })}
                </div>
              </section>
            )}
            <PayslipView payslip={selectedPayslip} language={payslipLanguage} period={selectedPayslipPeriod} />
            <div className="flex gap-2.5">
              <button type="button" onClick={() => downloadPayslipPdf(selectedPayslip, 'Employer')} className={primaryBtn}>
                <Download size={20} aria-hidden="true" />
                <span className={ur ? 'm-urdu' : undefined}>{ur ? 'پی ڈی ایف ڈاؤن لوڈ کریں (انگریزی)' : 'Download PDF'}</span>
              </button>
              {canSharePdf && (
                <button type="button" onClick={() => void sharePayslip(selectedPayslip)} aria-label="Share payslip PDF"
                  className="m-press flex min-h-[56px] w-14 shrink-0 items-center justify-center rounded-2xl bg-white text-emerald-800 ring-[1.5px] ring-inset ring-emerald-700/40 hover:bg-emerald-50">
                  <Share2 size={20} aria-hidden="true" />
                </button>
              )}
            </div>
          </>
        ) : (
          <div className="m-card flex flex-col items-center px-6 py-10 text-center">
            <EmptyIllustration kind="payslip" />
            <p className="mt-3 text-[17px] font-bold text-slate-900">No payslip data available.</p>
            <p className="mt-1 text-[13px] text-slate-600">Your payslip appears here once HR disburses the month’s salary.</p>
          </div>
        )}
      </div>
    </div>
  );

  const navItems = ([
    { tab: 'home', icon: House, label: ur ? 'ہوم' : 'Home' },
    { tab: 'punch', icon: ScanFace, label: ur ? 'حاضری' : 'Attend' },
    { tab: 'leave', icon: CalendarDays, label: ur ? 'چھٹی' : 'Leave' },
    { tab: 'payslips', icon: ReceiptText, label: ur ? 'تنخواہ' : 'Payslip' },
  ] as const).filter(item => item.tab !== 'punch' || Boolean(activeMobileDuty));

  // ── App shell ──────────────────────────────────────────────────────────────
  const appShell = (
    <div className="m-app relative flex h-full w-full flex-col overflow-hidden">
      {/* Confirmation / error snackbar */}
      <AnimatePresence>
        {waNotice && (
          <motion.div role="status" aria-live="polite"
            initial={{ y: -24, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: -24, opacity: 0 }}
            className="absolute left-3 right-3 z-[60] flex items-start gap-3 rounded-2xl bg-slate-900 p-3.5 text-white shadow-2xl"
            style={{ top: 'calc(10px + env(safe-area-inset-top, 0px))' }}>
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-emerald-500 text-[11px] font-bold text-emerald-950">HR</span>
            <div className="min-w-0 flex-1 text-[13px] leading-snug">
              <div className="flex justify-between font-bold"><span>HR Notifications</span><span className="text-[12px] font-medium text-slate-400">now</span></div>
              <p className="mt-0.5 text-slate-100">{waNotice}</p>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <main ref={screenScrollRef} className="m-scroll relative flex-1 overflow-y-auto overscroll-contain" id="mob-screen-scroll">
        <AnimatePresence mode="wait" initial={false}>
          <motion.div key={mobileTab} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.18 }}>
            {mobileTab === 'home' && homeScreen}
            {mobileTab === 'punch' && punchScreen}
            {mobileTab === 'leave' && leaveScreen}
            {mobileTab === 'payslips' && payslipScreen}
          </motion.div>
        </AnimatePresence>
      </main>

      <BottomNav<typeof mobileTab> items={navItems} active={mobileTab} onChange={setMobileTab} />
      {leaveSheet}
      {regularizationSheet}
    </div>
  );

  if (hideMockPhoneFrame) {
    return (
      <div className="h-full w-full" id="native-mobile-container">
        {appShell}
      </div>
    );
  }

  return (
    <div className="relative mx-auto flex h-[720px] w-full max-w-[400px] flex-col overflow-hidden rounded-[44px] border-[10px] border-slate-900 bg-slate-900 shadow-2xl" id="mob-emulate-container">
      <div className="flex items-center justify-between bg-[#053b3a] px-6 pb-1 pt-2 text-[12px] font-semibold text-white">
        <span className="m-num">{currentTime.toLocaleTimeString('en-PK', { hour: '2-digit', minute: '2-digit', hour12: false })}</span>
        <span className="h-5 w-20 rounded-full bg-slate-900" aria-hidden="true" />
        <span>4G · 84%</span>
      </div>
      <div className="min-h-0 flex-1">{appShell}</div>
    </div>
  );
}
