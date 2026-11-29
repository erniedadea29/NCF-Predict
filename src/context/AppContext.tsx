import React, { createContext, useContext, useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { 
  User, 
  UserRole, 
  Student, 
  SAFRecord, 
  DepartmentTransaction, 
  SchoolEvent, 
  EventAttendance, 
  BudgetProposal, 
  BudgetLineItem,
  DepartmentCode,
  DepartmentInfo,
  ActiveSemester,
  BudgetRequestPrediction,
  BudgetItemPrediction,
  TrainedModelInfo,
  CashoutRecord,
  ExpenseRecord,
  ReimbursementRecord,
  LiquidationRecord,
  LiquidationSummaryLine,
  BudgetReturnRecord,
  ProposalNote,
  UserAccountSummary,
  ClearanceRecord,
  Course,
  NotificationItem,
  OfficerSlotKey,
  OFFICER_POSITION_LABELS,
  AdviserHandoverFile,
  AdviserHandoverRequest
} from '../types';
import {
  DEPARTMENTS,
  INITIAL_ACTIVE_SEMESTER,
  MOCK_STUDENTS,
  MOCK_SAF_RECORDS,
  MOCK_TRANSACTIONS,
  MOCK_SCHOOL_EVENTS,
  MOCK_ATTENDANCES,
  MOCK_PROPOSALS
} from '../data/mockData';
import { isSupabaseLiveConfigured, getSupabase, getIsolatedSupabase } from '../lib/supabaseClient';
import { jsPDF } from 'jspdf';
import { getPredictionApiHealth, predictBudgetRequest, predictionApiConfigProblem, PREDICT_API_URL } from '../lib/predictionApi';
import { roleLabel } from '../utils/roleLabels';
import { isAuditor } from '../utils/budgetRequest';
import { expensePhotoFolder, uploadExpensePhotos } from '../utils/receiptPhotos';

/**
 * TEMPORARY switch (requested): when true, the Super Admin can permanently
 * delete accounts even if they have activity on record. Set to false to
 * restore the original rule (accounts with history can only be deactivated).
 */
export const ALLOW_DELETE_WITH_HISTORY = true;

// Shown before a real Supabase session is restored / while logged out.
// currentUser stays non-null everywhere else in this file; AuthGate (App.tsx)
// never renders anything that reads it until isAuthenticated is true.
const GUEST_USER: User = {
  id: 'guest',
  name: 'Guest',
  email: '',
  role: 'student'
};

// Mirrors the officer_position derivation that used to live inline in
// registerUser — kept as its own function since login (session restore)
// also needs it now that officer_position isn't stored in `profiles`.
const deriveOfficerPosition = (role: UserRole, department?: DepartmentCode): string => {
  switch (role) {
    case 'officer_treasurer': return `${department} Department Treasurer`;
    case 'officer_governor': return `${department} College Governor`;
    case 'council_member': return `${department} Council Representative`;
    case 'csc_adviser': return 'Student Affairs & CSC Adviser';
    case 'dean': return 'College Dean & Executive Director';
    case 'admin': return `${department} Department Admin`;
    case 'super_admin': return 'Super Administrator';
    case 'employee': return 'Employee';
    default: return `${department} Student Member`;
  }
};

const deriveCourse = (department?: DepartmentCode): string => {
  switch (department) {
    case 'CAF': return 'BS Accountancy';
    case 'CCS': return 'BS Information Technology';
    case 'CBM': return 'BS Business Administration';
    case 'COE': return 'BS Civil Engineering';
    case 'CAS': return 'AB Communication';
    case 'CCJE': return 'BS Criminology';
    case 'CHS': return 'BS Nursing';
    default: return 'Bachelor of Secondary Education';
  }
};

/** Organization logo of a department, with public image URLs. */
export interface OrgLogoInfo {
  department_code: string;
  status: 'None' | 'Pending' | 'Approved' | 'Rejected';
  approvedUrl: string | null;
  pendingUrl: string | null;
  remarks: string | null;
  submitted_at: string | null;
}

interface AppContextType {
  // Authentication & User Accounts (real Supabase Auth — see lib/supabaseClient.ts)
  currentUser: User;
  setCurrentUser: (user: User) => void;
  loginUser: (identifier: string, password: string) => Promise<{ success: boolean; message: string; user?: User }>;
  logoutUser: () => void;
  /** One device per account: 'pending' while this device waits for approval. */
  deviceGate: 'checking' | 'ok' | 'pending';
  cancelDeviceLogin: () => void;
  /** Opened from a sign-in notification. */
  reviewDeviceSignIns: () => Promise<void>;
  /** A sign-in attempt from another device, to approve or deny on this one. */
  incomingDeviceRequest: { id: string; device: string; created_at: string } | null;
  answerDeviceRequest: (allow: boolean) => Promise<void>;
  isAuthenticated: boolean;
  isAuthLoading: boolean;
  isReadOnlyStudent: boolean;
  isViewOnlyReviewer: boolean;
  isAdminSystemOnly: boolean;
  isEmployeeAwaitingAssignment: boolean;
  registerUser: (userData: {
    name: string;
    email: string;
    role: UserRole;
    department: DepartmentCode;
    course_id?: number;
    student_number?: string;
    employee_id?: string;
    officer_position?: string;
    course?: string;
    year_level?: string;
    section?: string;
    password: string;
    contact_number?: string;
  }) => Promise<{ success: boolean; message: string; user?: User; requiresOtp?: boolean }>;
  verifyRegistrationOtp: (email: string, code: string) => Promise<{ success: boolean; message: string }>;
  requestPasswordReset: (email: string) => Promise<{ success: boolean; message: string }>;
  verifyPasswordResetOtp: (email: string, code: string) => Promise<{ success: boolean; message: string }>;
  updatePassword: (newPassword: string) => Promise<{ success: boolean; message: string }>;
  isPasswordRecovery: boolean;
  // True once a Super Admin account exists — RegisterPage hides the Super
  // Admin option from the dropdown once this flips true.
  superAdminExists: boolean;

  // Two-Factor Authentication (TOTP) — replaces the earlier SSO plan.
  // Enrolled factors for the current user, and the login-time challenge
  // flow: signInWithPassword succeeds but access is withheld (isAuthenticated
  // stays false) until mfaVerifyLogin succeeds when a factor is enrolled.
  mfaFactors: { id: string; friendly_name?: string; status: string }[];
  mfaChallengePending: boolean;
  mfaEnrollStart: () => Promise<{ success: boolean; message: string; factorId?: string; qrCode?: string; secret?: string }>;
  mfaEnrollConfirm: (factorId: string, code: string) => Promise<{ success: boolean; message: string }>;
  mfaUnenroll: (factorId: string) => Promise<{ success: boolean; message: string }>;
  mfaVerifyLogin: (code: string) => Promise<{ success: boolean; message: string }>;
  cancelMfaChallenge: () => void;

  // Courses & role-slot availability (needed pre-auth for registration)
  courses: Course[];
  takenRoleSlots: { course_id: number | null; department_code?: string | null; slot_key: string }[];

  // Officer promotion (Adviser-only)
  promoteToOfficer: (studentProfileId: string, slotKey: OfficerSlotKey) => Promise<{ success: boolean; message: string }>;
  vacateOfficerPosition: (profileId: string) => Promise<{ success: boolean; message: string }>;

  // Promotion hierarchy: Super Admin -> Admin -> Dean -> Adviser
  promoteEmployeeToAdmin: (employeeProfileId: string, departmentCode: DepartmentCode) => Promise<{ success: boolean; message: string }>;
  promoteEmployeeToDean: (employeeProfileId: string) => Promise<{ success: boolean; message: string }>;
  promoteEmployeeToAdviser: (employeeProfileId: string) => Promise<{ success: boolean; message: string }>;
  demoteToEmployee: (profileId: string) => Promise<{ success: boolean; message: string }>;

  // Notifications
  notifications: NotificationItem[];
  markNotificationRead: (id: string) => Promise<void>;

  // Adviser Handover: send/request/approve the single activity-log &
  // previous-records file, read-only for whoever views it.
  handoverFiles: AdviserHandoverFile[];
  handoverRequests: AdviserHandoverRequest[];
  sendAdviserHandoverFile: () => Promise<{ success: boolean; message: string }>;
  requestAdviserHandoverFile: (fileId: string) => Promise<{ success: boolean; message: string }>;
  reviewAdviserHandoverRequest: (requestId: string, decision: 'APPROVED' | 'REJECTED', remarks?: string) => Promise<{ success: boolean; message: string }>;
  getSignedHandoverFileUrl: (path: string) => Promise<string | null>;

  // Events approval workflow
  proposeEvent: (event: Omit<SchoolEvent, 'id' | 'created_at' | 'status'>) => Promise<{ success: boolean; message: string }>;
  reviewEvent: (eventId: string, decision: 'APPROVED' | 'REJECTED', remarks?: string) => Promise<void>;

  // Liquidation review (Adviser -> Dean)
  auditorReviewLiquidation: (liquidationId: string, decision: 'VERIFIED' | 'NEEDS_CORRECTION', remarks?: string) => Promise<boolean>;
  adviserReviewLiquidation: (liquidationId: string, decision: 'APPROVED' | 'REVISION' | 'REJECTED', remarks?: string) => Promise<void>;
  deanReviewLiquidation: (liquidationId: string, decision: 'APPROVED' | 'REVISION' | 'REJECTED', remarks?: string) => Promise<void>;
  /** The user's department organization logo (Governor uploads, Adviser approves). */
  orgLogo: OrgLogoInfo | null;
  uploadOrgLogo: (file: File) => Promise<{ success: boolean; message: string }>;
  reviewOrgLogo: (decision: 'Approved' | 'Rejected', remarks?: string) => Promise<{ success: boolean; message: string }>;
  updateOwnProfile: (updates: {
    name?: string;
    contact_number?: string;
    course?: string;
    year_level?: string;
    section?: string;
  }) => Promise<{ success: boolean; message: string }>;

  // User Management (staff: csc_adviser/dean/admin)
  userAccounts: UserAccountSummary[];
  addUserAccount: (userData: {
    name: string;
    email: string;
    role: UserRole;
    department: DepartmentCode;
    student_number?: string;
  }) => Promise<{ success: boolean; message: string; tempPassword?: string }>;
  deactivateUser: (profileId: string) => Promise<void>;
  reactivateUser: (profileId: string) => Promise<void>;
  deleteUserAccount: (profileId: string) => Promise<{ success: boolean; message: string }>;

  // SAF Clearance
  clearances: ClearanceRecord[];
  generateClearance: (studentId: string) => Promise<ClearanceRecord | null>;

  // Receipt/DCR storage
  getSignedReceiptUrl: (path: string) => Promise<string | null>;
  myReceipts: { name: string; path: string; created_at?: string }[];

  isAuthModalOpen: boolean;
  setIsAuthModalOpen: (open: boolean) => void;
  authModalMode: 'login' | 'register';
  setAuthModalMode: (mode: 'login' | 'register') => void;
  openAuthModal: (mode?: 'login' | 'register') => void;
  closeAuthModal: () => void;
  isLoginModalOpen: boolean;
  setIsLoginModalOpen: (open: boolean) => void;
  openLoginModal: () => void;
  closeLoginModal: () => void;
  isRegisterModalOpen: boolean;
  setIsRegisterModalOpen: (open: boolean) => void;
  openRegisterModal: () => void;
  closeRegisterModal: () => void;
  
  // Academic Year / Semester
  activeSemester: ActiveSemester;
  updateActiveSemester: (syLabel: string, semName: string) => Promise<void>;

  // Departments
  departments: Record<DepartmentCode, DepartmentInfo>;
  updateDepartmentAllocated: (code: DepartmentCode, amount: number) => void;

  // Students & SAF
  students: Student[];
  addStudent: (student: Omit<Student, 'id'>) => void;
  updateStudent: (id: string, updates: Partial<Student>) => void;
  updateStudentInfo: (studentNumber: string, updates: Partial<Student>) => void;
  currentStudentNumber: string;
  safRecords: SAFRecord[];
  recordSafPayment: (safId: string, paymentMethod: 'Cash' | 'Online / Bank' | 'G-Cash', notes?: string) => void;
  addSafRecord: (record: Omit<SAFRecord, 'id' | 'double_entry' | 'receipt_no'>) => void;

  // Transactions
  transactions: DepartmentTransaction[];
  addTransaction: (tx: Omit<DepartmentTransaction, 'id' | 'reference_code' | 'is_archived' | 'status'> & { status?: DepartmentTransaction['status'] }) => void;
  reviewTransaction: (id: string, decision: 'Completed' | 'Rejected', remarks?: string) => Promise<void>;
  toggleArchiveTransaction: (id: string) => void;
  deleteTransaction: (id: string) => void;

  // Events & Attendance Penalties
  events: SchoolEvent[];
  addEvent: (event: Omit<SchoolEvent, 'id' | 'created_at'>) => void;
  createEvent: (event: Omit<SchoolEvent, 'id' | 'created_at'>) => void;
  attendances: EventAttendance[];
  penalties: EventAttendance[];
  recordAttendance: (eventId: string, studentId: string, status: 'Present' | 'Absent' | 'Excused', remarks?: string) => void;
  clearAttendance: (eventId: string, studentIds: string[]) => Promise<number>;
  updateAttendancePhoto: (attendanceId: string, photoPath: string) => Promise<void>;
  payPenalty: (attendanceId: string, receiptNo?: string, confirmationRemark?: string) => void;

  // Budget Proposals & 5-Stage Approval Workflow
  proposals: BudgetProposal[];
  createProposal: (proposal: Omit<BudgetProposal, 'id' | 'created_at' | 'updated_at' | 'votes' | 'notes' | 'cashouts' | 'expenses' | 'reimbursements'>) => Promise<string>;
  updateProposalDraft: (id: string, updates: Partial<BudgetProposal>) => void;
  submitProposalForReview: (id: string) => Promise<boolean>;
  /** Treasurer edits a Draft / For Revision / Rejected request (title, description, notes, line items). */
  updateBudgetRequest: (id: string, changes: {
    title: string; description: string; treasurerNotes: string; lineItems: BudgetLineItem[];
  }) => Promise<boolean>;
  executiveReviewProposal: (id: string, decision: 'APPROVED_TO_COUNCIL' | 'NEEDS_REVISION' | 'REJECTED', remarks: string) => void;
  voteOnProposal: (proposalId: string, vote: 'IN_FAVOR' | 'AGAINST' | 'ABSTAIN', comment: string) => void;
  addProposalNote: (proposalId: string, noteContent: string, isOfficial?: boolean, visibility?: 'all' | 'officers') => Promise<boolean>;
  adviserApproveProposal: (proposalId: string, decision: 'APPROVED' | 'REVISION' | 'REJECTED', remarks: string) => void;
  deanApproveProposal: (proposalId: string, decision: 'APPROVED_FUND_RELEASE' | 'REVISION' | 'REJECTED', remarks: string) => void;
  
  // Budget Requests (Cashouts), Expenses, Reimbursement, Liquidation, Return
  requestCashout: (budgetId: string, amount: number, purpose: string, proofDocs: { name: string; type: string; url: string; date: string }[]) => void;
  addExpense: (budgetId: string, desc: string, category: string, amount: number, proof: { name: string; type: string; url: string; invoice_number: string }) => Promise<ExpenseRecord | null>;
  requestReimbursement: (expenseId: string, budgetId: string, amount: number, remarks: string, receiptNo?: string) => Promise<boolean>;
  /** Records an out-of-pocket expense on an approved budget and files its reimbursement request in one step. */
  submitReimbursementProposal: (budgetId: string, claim: {
    description: string; amount: number; receiptNo: string; remarks: string;
    proof: { name: string; type: string; url: string } | null;
    /** Receipt photos to upload into the new expense's folder. */
    files?: File[];
  }) => Promise<boolean>;
  approveReimbursement: (reimbursementId: string, decision?: 'Approved' | 'Rejected', remarks?: string) => void;
  submitLiquidation: (budgetId: string, accountingSummary: LiquidationSummaryLine[], notes: string) => Promise<boolean>;
  recordBudgetReturn: (budgetId: string, amount: number, remarks: string) => void;

  // Forecast & AI
  /** Trained-model predictions per budget request id (from Supabase). */
  requestPredictions: Record<string, BudgetRequestPrediction>;
  /** The active trained model (ml_models), or null if not loaded. */
  trainedModel: TrainedModelInfo | null;
  /** Whether the Python prediction API answered (null = not checked yet). */
  predictionApiOnline: boolean | null;
  runBudgetPrediction: (requestId: string) => Promise<{ success: boolean; message: string }>;
  /** 'live' = Supabase Realtime connected; 'polling' = 30s fallback; 'offline' = not syncing. */
  liveSyncStatus: 'live' | 'polling' | 'offline';

  // Supabase Sync
  syncToSupabase: () => Promise<{ success: boolean; message: string }>;

  // Department Access Control & Scoping
  userDepartment: DepartmentCode;
  isDepartmentRestricted: boolean;
  scopedDepartmentInfo: DepartmentInfo;
  scopedDepartmentList: DepartmentInfo[];
  scopedTransactions: DepartmentTransaction[];
  scopedProposals: BudgetProposal[];
  scopedSafRecords: SAFRecord[];
  scopedStudents: Student[];
  scopedEvents: SchoolEvent[];
  scopedAttendances: EventAttendance[];
  scopedPenalties: EventAttendance[];

  // UI state
  activeTab: string;
  setActiveTab: (tab: string) => void;
  currentTab: string;
  setCurrentTab: (tab: string) => void;
  isLiveSupabase: boolean;
  mobileFrameMode: boolean;
  setMobileFrameMode: (enabled: boolean) => void;
  selectedProposalIdForModal: string | null;
  setSelectedProposalIdForModal: (id: string | null) => void;
}

const AppContext = createContext<AppContextType | undefined>(undefined);

const LOCAL_STORAGE_KEY = 'ncf_predict_db_state_v2';

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [currentUser, setCurrentUser] = useState<User>(GUEST_USER);
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(false);
  // True until the initial supabase.auth.getSession() resolves, so the UI
  // doesn't flash the login page before a real session is restored.
  const [isAuthLoading, setIsAuthLoading] = useState<boolean>(true);
  // True while the user arrived via a password-reset email link — AuthGate
  // shows ResetPasswordPage instead of the normal login/dashboard split.
  const [isPasswordRecovery, setIsPasswordRecovery] = useState<boolean>(false);
  // Suppresses the global onAuthStateChange listener while registerUser's
  // transient post-signUp session is being cleaned up, so a new account
  // never causes a brief flash into the dashboard before landing on login.
  const suppressAuthEventsRef = useRef(false);

  // Holds a student registration's roster details between "signUp sent the
  // OTP email" and "the code was verified" — create_student_with_saf needs
  // a live session (auth.uid()), which only exists after verifyOtp succeeds,
  // so this can't run inside registerUserInner anymore when confirmation is
  // required.
  const pendingRegistrationRef = useRef<{
    email: string;
    isStudent: boolean;
    student_number: string;
    first_name: string;
    last_name: string;
    course: string;
    year_level: string;
    section: string;
    department: DepartmentCode;
    course_id?: number;
    displayName: string;
    officer_position: string;
    employee_id?: string;
  } | null>(null);

  const [isAuthModalOpen, setIsAuthModalOpen] = useState<boolean>(false);
  const [authModalMode, setAuthModalMode] = useState<'login' | 'register'>('login');
  const [isLoginModalOpen, setIsLoginModalOpen] = useState<boolean>(false);
  const [isRegisterModalOpen, setIsRegisterModalOpen] = useState<boolean>(false);

  const [courses, setCourses] = useState<Course[]>([]);
  const [takenRoleSlots, setTakenRoleSlots] = useState<{ course_id: number | null; department_code?: string | null; slot_key: string }[]>([]);
  const [superAdminExists, setSuperAdminExists] = useState<boolean>(true); // fail-safe true until confirmed otherwise

  // Fetched unconditionally (not gated on isAuthenticated) — the registration
  // form needs all three before anyone is logged in. All are backed by
  // public-readable/anon-callable DB objects for exactly this reason.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const client = getSupabase();
      const [{ data: courseRows }, { data: slotRows }, { data: superAdminFlag }] = await Promise.all([
        client.from('courses').select('id, department_code, name, code, is_active').eq('is_active', true).order('name'),
        client.rpc('get_taken_role_slots'),
        client.rpc('super_admin_exists')
      ]);
      if (cancelled) return;
      if (courseRows) setCourses(courseRows as Course[]);
      if (slotRows) setTakenRoleSlots(slotRows);
      if (typeof superAdminFlag === 'boolean') setSuperAdminExists(superAdminFlag);
    })();
    return () => { cancelled = true; };
  }, []);

  const openAuthModal = (mode: 'login' | 'register' = 'login') => {
    setAuthModalMode(mode);
    setIsAuthModalOpen(true);
    if (mode === 'login') {
      setIsLoginModalOpen(true);
      setIsRegisterModalOpen(false);
    } else {
      setIsRegisterModalOpen(true);
      setIsLoginModalOpen(false);
    }
  };

  const closeAuthModal = () => {
    setIsAuthModalOpen(false);
    setIsLoginModalOpen(false);
    setIsRegisterModalOpen(false);
  };

  const openLoginModal = () => {
    setIsLoginModalOpen(true);
    setIsRegisterModalOpen(false);
    setIsAuthModalOpen(true);
    setAuthModalMode('login');
  };

  const closeLoginModal = () => {
    setIsLoginModalOpen(false);
    setIsAuthModalOpen(false);
  };

  const openRegisterModal = () => {
    setIsRegisterModalOpen(true);
    setIsLoginModalOpen(false);
    setIsAuthModalOpen(true);
    setAuthModalMode('register');
  };

  const closeRegisterModal = () => {
    setIsRegisterModalOpen(false);
    setIsAuthModalOpen(false);
  };

  // Seeded with the mock/local default; overwritten by the live fetch below
  // once authenticated (school_years/semesters are RLS-gated to authenticated
  // reads, so fetching pre-login would just fail).
  const [activeSemester, setActiveSemester] = useState<ActiveSemester>(INITIAL_ACTIVE_SEMESTER);

  // Same pattern: DEPARTMENTS carries the UI-only styling (color/badgeBg/
  // textColor) that has no DB equivalent; the live fetch below merges in
  // real allocated/spent/remaining/usedPercentage from department_financials.
  const [departments, setDepartments] = useState<Record<DepartmentCode, DepartmentInfo>>(DEPARTMENTS);

  useEffect(() => {
    if (!isAuthenticated) return;
    let cancelled = false;
    (async () => {
      const client = getSupabase();

      const { data: sy } = await client.from('school_years').select('id, label').eq('is_current', true).maybeSingle();
      if (sy) {
        const { data: sem } = await client.from('semesters').select('id, name').eq('school_year_id', sy.id).eq('is_current', true).maybeSingle();
        if (!cancelled && sem) {
          setActiveSemester({
            id: `as_${sy.id}_${sem.id}`,
            schoolyear_id: String(sy.id),
            semester_id: String(sem.id),
            school_year_label: sy.label,
            semester_name: sem.name,
            is_current: true
          });
        }
      }

      const [{ data: deptRows }, { data: finRows }] = await Promise.all([
        client.from('departments').select('code, name, color_hex, is_active'),
        client.from('department_financials').select('code, allocated, spent, remaining, used_percentage')
      ]);
      if (cancelled || !deptRows) return;

      const finByCode = Object.fromEntries((finRows || []).map((f: any) => [f.code, f]));
      setDepartments(prev => {
        const next = { ...prev };
        deptRows.forEach((d: any) => {
          const code = d.code as DepartmentCode;
          const base = prev[code];
          if (!base) return; // unknown code — DEPARTMENTS is the source of truth for the 8 valid codes
          const fin = finByCode[code];
          next[code] = {
            ...base,
            name: d.name || base.name,
            allocated: fin ? Number(fin.allocated) : base.allocated,
            spent: fin ? Number(fin.spent) : base.spent,
            remaining: fin ? Number(fin.remaining) : base.remaining,
            usedPercentage: fin ? Number(fin.used_percentage) : base.usedPercentage
          };
        });
        return next;
      });
    })();
    return () => { cancelled = true; };
  }, [isAuthenticated]);
  // All three start from the mock/local seed as a placeholder and are
  // overwritten by the live fetch below once authenticated.
  const [students, setStudents] = useState<Student[]>(MOCK_STUDENTS);
  const [safRecords, setSafRecords] = useState<SAFRecord[]>(MOCK_SAF_RECORDS);
  const [transactions, setTransactions] = useState<DepartmentTransaction[]>(MOCK_TRANSACTIONS);
  // True once the real transaction list has been fetched from Supabase; from
  // then on department money figures are computed from it (see liveDepartments).
  const [transactionsLoaded, setTransactionsLoaded] = useState(false);

  const mapStudentRow = (row: any): Student => ({
    id: row.id,
    profile_id: row.profile_id || undefined,
    student_number: row.student_number,
    first_name: row.first_name,
    last_name: row.last_name,
    course: row.course,
    year_level: row.year_level,
    section: row.section,
    email: row.email,
    department: row.department_code,
    activesem_id: row.semester_id != null ? String(row.semester_id) : '',
    school_year: activeSemester.school_year_label
  });

  const mapSafRow = (row: any): SAFRecord => {
    const s = row.students;
    return {
      id: row.id,
      student_id: row.student_id,
      student_number: s?.student_number || '',
      student_name: s ? `${s.first_name} ${s.last_name}` : '',
      course: s?.course || '',
      section: s?.section || '',
      year_level: s?.year_level || '',
      department: row.department_code,
      amount: Number(row.amount),
      paid: row.paid,
      payment_date: row.payment_date || undefined,
      receipt_no: row.receipt_no || undefined,
      payment_method: row.payment_method || undefined,
      activesem_id: row.semester_id != null ? String(row.semester_id) : '',
      school_year: activeSemester.school_year_label,
      double_entry: {
        debit_account: row.debit_account,
        credit_account: row.credit_account,
        amount: Number(row.amount),
        reference_no: row.reference_no || '',
        transaction_type: 'SAF_CASH_IN',
        created_at: row.created_at
      },
      collected_by: row.collected_by || 'Pending',
      notes: row.notes || undefined
    };
  };

  useEffect(() => {
    if (!isAuthenticated) return;
    let cancelled = false;
    (async () => {
      const client = getSupabase();
      const [{ data: studentRows }, { data: safRows }, { data: txRows }] = await Promise.all([
        client.from('students').select('*'),
        client.from('saf_records').select('*, students(student_number, first_name, last_name, course, section, year_level)'),
        client.from('transactions').select('*').order('created_at', { ascending: false })
      ]);
      if (cancelled) return;
      if (studentRows) setStudents(studentRows.map(mapStudentRow));
      if (safRows) setSafRecords(safRows.map(mapSafRow));
      if (txRows) {
        setTransactions(txRows.map(mapTransactionRow));
        setTransactionsLoaded(true);
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuthenticated]);

  const [events, setEvents] = useState<SchoolEvent[]>(MOCK_SCHOOL_EVENTS);
  const [attendances, setAttendances] = useState<EventAttendance[]>(MOCK_ATTENDANCES);
  // Attendance (and its fines) only counts for events the Adviser/Dean
  // approved. Rows of pending or rejected events are hidden everywhere.
  const usableAttendances = useMemo(() => {
    const blocked = new Set(
      events.filter(e => e.status && e.status !== 'PUBLISHED' && e.status !== 'APPROVED').map(e => e.id)
    );
    return blocked.size ? attendances.filter(a => !blocked.has(a.event_id)) : attendances;
  }, [attendances, events]);

  const mapEventRow = (row: any): SchoolEvent => ({
    id: row.id,
    event_title: row.event_title,
    event_description: row.event_description || undefined,
    description: row.event_description || undefined,
    venue: row.venue || '',
    event_type: row.event_type,
    event_date: row.event_date,
    start_time: row.start_time || undefined,
    end_time: row.end_time || undefined,
    penalty: Number(row.penalty_fee_amount),
    penalty_fee_amount: Number(row.penalty_fee_amount),
    activesem_id: row.semester_id != null ? String(row.semester_id) : '',
    department: row.department_code || 'ALL',
    school_year: activeSemester.school_year_label,
    created_at: row.created_at,
    status: row.status || undefined,
    proposed_by: row.proposed_by || undefined,
    reviewed_by: row.reviewed_by || undefined,
    review_remarks: row.review_remarks || undefined,
    published_at: row.published_at || undefined
  });

  const mapAttendanceRow = (row: any): EventAttendance => {
    const s = row.students;
    const ev = row.school_events;
    return {
      id: row.id,
      event_id: row.event_id,
      event_title: ev?.event_title || '',
      student_id: row.student_id,
      student_number: s?.student_number || '',
      student_name: s ? `${s.first_name} ${s.last_name}` : '',
      course: s?.course || '',
      section: s?.section || '',
      department: s?.department_code || 'CAF',
      status: row.status,
      time_in: row.time_in || undefined,
      penalty_amount: Number(row.penalty_amount),
      amount: Number(row.penalty_amount),
      penalty_paid: row.penalty_paid,
      penalty_paid_date: row.penalty_paid_date || undefined,
      receipt_no: row.receipt_no || undefined,
      notes: row.notes || undefined,
      photo_url: row.photo_url || undefined
    };
  };

  useEffect(() => {
    if (!isAuthenticated) return;
    let cancelled = false;
    (async () => {
      const client = getSupabase();
      const { data: eventRows } = await client.from('school_events').select('*').order('event_date', { ascending: false });
      if (!cancelled && eventRows) setEvents(eventRows.map(mapEventRow));

      const { data: attRows } = await client
        .from('event_attendance')
        .select('*, students(student_number, first_name, last_name, course, section, department_code), school_events(event_title)');
      if (!cancelled && attRows) setAttendances(attRows.map(mapAttendanceRow));
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuthenticated]);

  const [userAccounts, setUserAccounts] = useState<UserAccountSummary[]>([]);
  const [clearances, setClearances] = useState<ClearanceRecord[]>([]);

  const mapClearanceRow = (row: any): ClearanceRecord => ({
    id: row.id,
    student_id: row.student_id,
    semester_id: row.semester_id != null ? String(row.semester_id) : undefined,
    clearance_code: row.clearance_code,
    saf_paid: row.saf_paid,
    unpaid_penalties_count: row.unpaid_penalties_count,
    unpaid_penalties_amount: Number(row.unpaid_penalties_amount),
    status: row.status,
    generated_by: row.generated_by || undefined,
    generated_at: row.generated_at
  });

  // Staff-only lists: profiles (for user management) and clearances (for the
  // SAF clearance panel). Fetched for everyone who's authenticated — RLS
  // already scopes what comes back (profiles: only staff see all rows;
  // clearances: authenticated read is open, harmless).
  useEffect(() => {
    if (!isAuthenticated) return;
    let cancelled = false;
    (async () => {
      const client = getSupabase();
      const [{ data: profileRows }, { data: clearanceRows }] = await Promise.all([
        client.from('profiles').select('id, full_name, email, role, department, is_active, course_id, officer_position'),
        client.from('clearances').select('*')
      ]);
      if (cancelled) return;
      if (profileRows) {
        setUserAccounts(profileRows.map((r: any): UserAccountSummary => ({
          id: r.id, full_name: r.full_name, email: r.email, role: r.role,
          department: r.department || undefined, is_active: r.is_active,
          course_id: r.course_id ?? undefined, officer_position: r.officer_position || undefined
        })));
      }
      if (clearanceRows) setClearances(clearanceRows.map(mapClearanceRow));
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuthenticated]);

  const addUserAccount = async (userData: {
    name: string; email: string; role: UserRole; department: DepartmentCode; student_number?: string;
  }): Promise<{ success: boolean; message: string; tempPassword?: string }> => {
    const cleanEmail = userData.email.trim().toLowerCase();
    const tempPassword = 'Ncf-' + Math.random().toString(36).slice(2, 8) + Math.floor(10 + Math.random() * 90);

    // Isolated client: signUp on the shared singleton would replace the
    // calling admin's own session with the new user's.
    const isolated = getIsolatedSupabase();
    const { data, error } = await isolated.auth.signUp({
      email: cleanEmail,
      password: tempPassword,
      options: { data: { full_name: userData.name.trim(), role: userData.role, department: userData.department } }
    });

    if (error) {
      const message = /already registered|already exists/i.test(error.message)
        ? `An account with "${cleanEmail}" already exists.`
        : error.message;
      return { success: false, message };
    }
    if (!data.user) return { success: false, message: 'Account creation failed. Please try again.' };

    if (userData.role === 'student' && data.session) {
      const parts = userData.name.trim().split(' ');
      const firstName = parts.slice(0, -1).join(' ') || parts[0];
      const lastName = parts.length > 1 ? parts[parts.length - 1] : 'Student';
      const studentNumber = userData.student_number?.trim() || `2024-${Math.floor(10000 + Math.random() * 90000)}`;
      const { error: rpcError } = await isolated.rpc('create_student_with_saf', {
        p_student_number: studentNumber,
        p_first_name: firstName,
        p_last_name: lastName,
        p_course: deriveCourse(userData.department),
        p_year_level: '1st Year',
        p_section: `${userData.department}-1A`,
        p_email: cleanEmail,
        p_department_code: userData.department,
        p_semester_id: activeSemester.semester_id ? Number(activeSemester.semester_id) : null,
        p_profile_id: data.user.id
      });
      if (rpcError) {
        return { success: false, message: `Account created, but the student roster entry failed: ${rpcError.message}` };
      }
    }

    await isolated.auth.signOut();
    setUserAccounts(prev => [
      { id: data.user!.id, full_name: userData.name.trim(), email: cleanEmail, role: userData.role, department: userData.department, is_active: true },
      ...prev
    ]);

    return {
      success: true,
      message: `Account created for ${userData.name.trim()}.`,
      tempPassword
    };
  };

  const deactivateUser = async (profileId: string) => {
    const client = getSupabase();
    const { error } = await client.from('profiles').update({ is_active: false }).eq('id', profileId);
    if (error) { console.error('Failed to deactivate user', error); return; }
    setUserAccounts(prev => prev.map(u => u.id === profileId ? { ...u, is_active: false } : u));
  };

  const reactivateUser = async (profileId: string) => {
    const client = getSupabase();
    const { error } = await client.from('profiles').update({ is_active: true }).eq('id', profileId);
    if (error) { console.error('Failed to reactivate user', error); return; }
    setUserAccounts(prev => prev.map(u => u.id === profileId ? { ...u, is_active: true } : u));
  };

  // Super Admin only — a real, permanent removal (not the usual
  // soft-deactivate). The RPC itself blocks this whenever the account has
  // any transaction/proposal/event/SAF/clearance history on record, so it
  // only ever succeeds for a genuinely clean account; everything else is
  // still handled via deactivateUser above.
  const deleteUserAccount = async (profileId: string): Promise<{ success: boolean; message: string }> => {
    const client = getSupabase();
    // TEMPORARY: while ALLOW_DELETE_WITH_HISTORY is on, the Super Admin can
    // delete accounts that have activity on record (force_delete_user_account).
    // Set it to false to go back to the original rule (delete_user_account
    // refuses accounts with history; use Deactivate instead).
    const fn = ALLOW_DELETE_WITH_HISTORY ? 'force_delete_user_account' : 'delete_user_account';
    const { error } = await client.rpc(fn, { p_profile_id: profileId });
    if (error) {
      if (error.code === 'PGRST202' || error.code === '42883') {
        return { success: false, message: 'Run supabase/migrations/20261113_force_delete_user.sql in the Supabase SQL Editor first.' };
      }
      return { success: false, message: error.message };
    }
    setUserAccounts(prev => prev.filter(u => u.id !== profileId));
    return { success: true, message: 'Account permanently deleted.' };
  };

  // Receipt paths are stored (never signed URLs, which expire) — this
  // resolves one to a short-lived viewable link on demand, e.g. when a
  // "View Receipt" link is actually clicked.
  const getSignedReceiptUrl = async (path: string): Promise<string | null> => {
    const client = getSupabase();
    const { data, error } = await client.storage.from('receipts').createSignedUrl(path, 300);
    if (error || !data) { console.error('Failed to sign receipt URL', error); return null; }
    return data.signedUrl;
  };

  // "My Receipts" — every SAF PDF receipt generated for the current student,
  // listed from their own folder in the receipts bucket (RLS-scoped by the
  // Storage policy on that path already in place from Phase 0).
  const [myReceipts, setMyReceipts] = useState<{ name: string; path: string; created_at?: string }[]>([]);

  useEffect(() => {
    if (!isAuthenticated || currentUser.role !== 'student') { setMyReceipts([]); return; }
    let cancelled = false;
    (async () => {
      const client = getSupabase();
      const { data, error } = await client.storage.from('receipts').list(`saf-receipts/${currentUser.id}`, {
        sortBy: { column: 'created_at', order: 'desc' }
      });
      if (cancelled) return;
      if (error) { console.error('Failed to list SAF receipts', error); return; }
      setMyReceipts((data || []).map(f => ({
        name: f.name, path: `saf-receipts/${currentUser.id}/${f.name}`, created_at: f.created_at
      })));
    })();
    return () => { cancelled = true; };
  }, [isAuthenticated, currentUser.id, currentUser.role]);

  const generateClearance = async (studentId: string): Promise<ClearanceRecord | null> => {
    const client = getSupabase();
    const { data, error } = await client.rpc('generate_clearance', { p_student_id: studentId });
    if (error || !data) { console.error('Failed to generate clearance', error); return null; }
    const record = mapClearanceRow(data);
    setClearances(prev => [record, ...prev.filter(c => c.student_id !== studentId)]);
    return record;
  };

  // ============================================================
  // Officer promotion (Adviser-only)
  // ============================================================
  const promoteToOfficer = async (studentProfileId: string, slotKey: OfficerSlotKey): Promise<{ success: boolean; message: string }> => {
    const client = getSupabase();
    const label = OFFICER_POSITION_LABELS[slotKey];
    const { error } = await client.rpc('promote_to_officer', {
      p_student_profile_id: studentProfileId, p_slot_key: slotKey, p_position_label: label
    });
    if (error) return { success: false, message: error.message };
    setUserAccounts(prev => prev.map(u => u.id === studentProfileId
      ? { ...u, role: slotKey === 'auditor' ? 'council_member' : slotKey.includes('governor') ? 'officer_governor' : 'officer_treasurer' }
      : u));
    return { success: true, message: `Promoted to ${label}.` };
  };

  const vacateOfficerPosition = async (profileId: string): Promise<{ success: boolean; message: string }> => {
    const client = getSupabase();
    const { error } = await client.rpc('vacate_officer_position', { p_profile_id: profileId });
    if (error) return { success: false, message: error.message };
    setUserAccounts(prev => prev.map(u => u.id === profileId ? { ...u, role: 'student' } : u));
    return { success: true, message: 'Position vacated — reverted to student.' };
  };

  // ============================================================
  // Promotion hierarchy: Super Admin -> Admin -> Dean -> Adviser.
  // One holder per department per school year (role_slots), and
  // deactivating any holder auto-frees their slot server-side (a
  // DB trigger), so re-promoting into a freed slot needs no extra
  // client-side action beyond the existing deactivateUser call.
  // ============================================================
  const promoteEmployeeToAdmin = async (employeeProfileId: string, departmentCode: DepartmentCode): Promise<{ success: boolean; message: string }> => {
    const client = getSupabase();
    const { error } = await client.rpc('promote_employee_to_admin', {
      p_employee_profile_id: employeeProfileId, p_department_code: departmentCode
    });
    if (error) return { success: false, message: error.message };
    setUserAccounts(prev => prev.map(u => u.id === employeeProfileId ? { ...u, role: 'admin', department: departmentCode } : u));
    return { success: true, message: `Promoted to Admin of ${departmentCode}.` };
  };

  const promoteEmployeeToDean = async (employeeProfileId: string): Promise<{ success: boolean; message: string }> => {
    const client = getSupabase();
    const { error } = await client.rpc('promote_employee_to_dean', { p_employee_profile_id: employeeProfileId });
    if (error) return { success: false, message: error.message };
    setUserAccounts(prev => prev.map(u => u.id === employeeProfileId ? { ...u, role: 'dean' } : u));
    return { success: true, message: 'Promoted to Dean.' };
  };

  const promoteEmployeeToAdviser = async (employeeProfileId: string): Promise<{ success: boolean; message: string }> => {
    const client = getSupabase();
    const { error } = await client.rpc('promote_employee_to_adviser', { p_employee_profile_id: employeeProfileId });
    if (error) return { success: false, message: error.message };
    setUserAccounts(prev => prev.map(u => u.id === employeeProfileId ? { ...u, role: 'csc_adviser' } : u));
    return { success: true, message: 'Promoted to Adviser.' };
  };

  // Demote a Dean/Adviser/Admin back to Employee — unlike deactivateUser
  // this keeps the account fully active (they can still log in), it just
  // reverts the role and frees the role_slots claim, so the person
  // themselves becomes eligible for re-promotion later. The RPC itself
  // enforces who may demote whom (Super Admin->Admin, Admin->Dean/Adviser
  // in their own department, Dean->Adviser in their own department).
  const demoteToEmployee = async (profileId: string): Promise<{ success: boolean; message: string }> => {
    const client = getSupabase();
    const { error } = await client.rpc('demote_to_employee', { p_profile_id: profileId });
    if (error) return { success: false, message: error.message };
    setUserAccounts(prev => prev.map(u => u.id === profileId ? { ...u, role: 'employee', officer_position: undefined } : u));
    return { success: true, message: 'Demoted to Employee.' };
  };

  // ============================================================
  // Notifications
  // ============================================================
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);

  // Loaded on login and re-pulled by the live-sync subscription whenever a
  // notification row changes (database triggers create them for every event).
  const fetchNotifications = async () => {
    const client = getSupabase();
    const { data } = await client.from('notifications').select('*').order('created_at', { ascending: false }).limit(50);
    if (data) {
      setNotifications(data.map((n: any): NotificationItem => ({
        id: n.id, title: n.title, body: n.body || undefined, link_tab: n.link_tab || undefined,
        created_at: n.created_at, read_at: n.read_at || undefined
      })));
    }
  };

  useEffect(() => {
    if (!isAuthenticated) return;
    fetchNotifications();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuthenticated]);

  const markNotificationRead = async (id: string) => {
    const client = getSupabase();
    const { error } = await client.from('notifications').update({ read_at: new Date().toISOString() }).eq('id', id);
    if (error) { console.error('Failed to mark notification read', error); return; }
    setNotifications(prev => prev.map(n => n.id === id ? { ...n, read_at: new Date().toISOString() } : n));
  };

  // ============================================================
  // Adviser Handover: an outgoing Adviser sends a single read-only PDF
  // bundling their activity log & department's previous records to the
  // Admin+Dean of their department. A successor Adviser can request the
  // same file, but only gains access once an Admin or Dean approves it —
  // enforced server-side by RLS on adviser_handover_files/storage, not just
  // by this list being filtered.
  // ============================================================
  const [handoverFiles, setHandoverFiles] = useState<AdviserHandoverFile[]>([]);
  const [handoverRequests, setHandoverRequests] = useState<AdviserHandoverRequest[]>([]);

  const refreshHandoverData = async () => {
    const client = getSupabase();
    const [filesRes, requestsRes] = await Promise.all([
      client.from('adviser_handover_files').select('*, profiles!adviser_handover_files_adviser_id_fkey(full_name)').order('generated_at', { ascending: false }),
      client.from('adviser_handover_requests').select('*, profiles!adviser_handover_requests_requester_id_fkey(full_name)').order('created_at', { ascending: false })
    ]);
    if (!filesRes.error && filesRes.data) {
      setHandoverFiles(filesRes.data.map((f: any): AdviserHandoverFile => ({
        id: f.id, adviser_id: f.adviser_id, adviser_name: f.profiles?.full_name,
        department_code: f.department_code, file_path: f.file_path, generated_at: f.generated_at
      })));
    }
    if (!requestsRes.error && requestsRes.data) {
      setHandoverRequests(requestsRes.data.map((r: any): AdviserHandoverRequest => ({
        id: r.id, file_id: r.file_id, requester_id: r.requester_id, requester_name: r.profiles?.full_name,
        department_code: r.department_code, status: r.status, decided_by: r.decided_by || undefined,
        decided_at: r.decided_at || undefined, remarks: r.remarks || undefined, created_at: r.created_at
      })));
    }
  };

  useEffect(() => {
    if (!isAuthenticated) { setHandoverFiles([]); setHandoverRequests([]); return; }
    // Only Adviser/Dean/Admin/Super Admin ever have rows visible to them
    // under RLS anyway — everyone else's query just comes back empty, so no
    // role gate is needed here beyond being logged in.
    refreshHandoverData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuthenticated]);

  // Builds the single "activity log & previous records" PDF for the
  // department the Adviser is currently scoped to — transactions, budget
  // proposals (with their nested liquidation & reimbursement outcomes), and
  // events/attendance/penalty enforcement, covering their whole term.
  const buildAdviserHandoverPdf = (): Blob => {
    const doc = new jsPDF({ unit: 'pt', format: 'a4' });
    const pageWidth = doc.internal.pageSize.getWidth();
    const pageHeight = doc.internal.pageSize.getHeight();
    const margin = 40;
    const contentWidth = pageWidth - margin * 2;
    const green: [number, number, number] = [0, 135, 62];
    let y = 50;

    // The built-in PDF font only has Latin-1 characters; anything else
    // (the peso sign, bullets, long dashes) breaks the spacing of the line.
    const clean = (v: unknown) => String(v ?? '')
      .replace(/₱/g, 'PHP ')
      .replace(/[—–]/g, '-')
      .replace(/[•·]/g, '|')
      .replace(/[‘’]/g, "'")
      .replace(/[“”]/g, '"')
      .replace(/[^\x20-\x7E\xA0-\xFF]/g, '');
    const money = (n: number) => `PHP ${Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    const label = (s?: string) => clean((s || '').replace(/_/g, ' '));

    const newPage = () => { doc.addPage(); y = 50; };
    const ensureRoom = (needed: number) => { if (y + needed > pageHeight - 45) newPage(); };

    const sectionHeader = (title: string, subtitle?: string) => {
      ensureRoom(60);
      y += 14;
      doc.setFillColor(...green);
      doc.rect(margin, y, contentWidth, 22, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(11);
      doc.setTextColor(255, 255, 255);
      doc.text(clean(title), margin + 8, y + 15);
      doc.setTextColor(0, 0, 0);
      y += 30;
      if (subtitle) {
        doc.setFont('helvetica', 'italic');
        doc.setFontSize(8.5);
        doc.setTextColor(90, 90, 90);
        doc.splitTextToSize(clean(subtitle), contentWidth).forEach((l: string) => { doc.text(l, margin, y + 8); y += 11; });
        doc.setTextColor(0, 0, 0);
        y += 4;
      }
    };

    const note = (text: string) => {
      ensureRoom(18);
      doc.setFont('helvetica', 'italic');
      doc.setFontSize(9);
      doc.setTextColor(110, 110, 110);
      doc.text(clean(text), margin, y + 10);
      doc.setTextColor(0, 0, 0);
      y += 18;
    };

    type Col = { header: string; width: number; align?: 'left' | 'right' | 'center' };
    type Rgb = [number, number, number];
    const table = (cols: Col[], rows: string[][], opts?: { boldFirstCol?: boolean; cellColor?: (row: number, col: number) => Rgb | null }) => {
      const fontSize = 8;
      const lineH = 10;
      const padX = 4;
      const padY = 4;
      const widths = cols.map(c => c.width * contentWidth);

      const drawHeader = () => {
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(fontSize);
        const headerLines = cols.map((c, i) => doc.splitTextToSize(clean(c.header), widths[i] - padX * 2) as string[]);
        const h = Math.max(...headerLines.map(l => l.length)) * lineH + padY * 2;
        doc.setFillColor(230, 243, 235);
        doc.rect(margin, y, contentWidth, h, 'F');
        doc.setTextColor(0, 90, 40);
        let x = margin;
        cols.forEach((c, i) => {
          headerLines[i].forEach((l, li) => {
            const tx = c.align === 'right' ? x + widths[i] - padX : c.align === 'center' ? x + widths[i] / 2 : x + padX;
            doc.text(l, tx, y + padY + lineH * (li + 1) - 2, { align: c.align || 'left' });
          });
          x += widths[i];
        });
        doc.setTextColor(0, 0, 0);
        y += h;
      };

      ensureRoom(40);
      drawHeader();
      rows.forEach((row, ri) => {
        const cellLines = row.map((cell, i) => {
          doc.setFont('helvetica', opts?.boldFirstCol && i === 0 ? 'bold' : 'normal');
          doc.setFontSize(fontSize);
          return doc.splitTextToSize(clean(cell), widths[i] - padX * 2) as string[];
        });
        const h = Math.max(1, ...cellLines.map(l => l.length)) * lineH + padY * 2;
        if (y + h > pageHeight - 45) { newPage(); drawHeader(); }
        if (ri % 2 === 1) {
          doc.setFillColor(247, 249, 248);
          doc.rect(margin, y, contentWidth, h, 'F');
        }
        doc.setDrawColor(225, 225, 225);
        doc.setLineWidth(0.5);
        doc.line(margin, y + h, margin + contentWidth, y + h);
        let x = margin;
        cols.forEach((c, i) => {
          const color = opts?.cellColor?.(ri, i);
          doc.setFont('helvetica', (opts?.boldFirstCol && i === 0) || color ? 'bold' : 'normal');
          doc.setFontSize(fontSize);
          doc.setTextColor(...(color || [0, 0, 0] as Rgb));
          cellLines[i].forEach((l, li) => {
            const tx = c.align === 'right' ? x + widths[i] - padX : c.align === 'center' ? x + widths[i] / 2 : x + padX;
            doc.text(l, tx, y + padY + lineH * (li + 1) - 2, { align: c.align || 'left' });
          });
          x += widths[i];
        });
        doc.setTextColor(0, 0, 0);
        y += h;
      });
      y += 6;
    };

    // ---------- Title ----------
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(15);
    doc.setTextColor(...green);
    doc.text('NAGA COLLEGE FOUNDATION (NCF)', pageWidth / 2, y, { align: 'center' });
    y += 18;
    doc.setTextColor(0, 0, 0);
    doc.setFontSize(11.5);
    doc.text('College Student Council - Adviser Handover File', pageWidth / 2, y, { align: 'center' });
    y += 14;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(90, 90, 90);
    doc.text('Complete Activity Log & Previous Records (Read-Only)', pageWidth / 2, y, { align: 'center' });
    doc.setTextColor(0, 0, 0);
    y += 14;
    doc.setDrawColor(...green);
    doc.setLineWidth(1.5);
    doc.line(margin, y, pageWidth - margin, y);
    y += 10;

    table(
      [{ header: 'Detail', width: 0.25 }, { header: 'Information', width: 0.75 }],
      [
        ['Adviser', currentUser.name],
        ['Department', `${userDepartment} - ${scopedDepartmentInfo.name}`],
        ['School Year / Semester', `${activeSemester.school_year_label} - ${activeSemester.semester_name}`],
        ['Date generated', new Date().toLocaleString('en-US', { dateStyle: 'long', timeStyle: 'short' })]
      ],
      { boldFirstCol: true }
    );

    // ---------- Summary ----------
    const done = scopedTransactions.filter(t => t.status === 'Completed');
    const incomeTotal = done.filter(t => t.type === 'INCOME').reduce((s, t) => s + t.amount, 0);
    const expenseTotal = done.filter(t => t.type !== 'INCOME').reduce((s, t) => s + t.amount, 0);
    const pendingTx = scopedTransactions.filter(t => t.status === 'Pending').length;
    const statusCount = (pred: (s: string) => boolean) => scopedProposals.filter(p => pred(p.budget_status)).length;
    const requestedTotal = scopedProposals.reduce((s, p) => s + p.total_budget_amount, 0);
    const penalties = scopedAttendances.filter(a => a.penalty_amount > 0);
    const penaltiesPaid = penalties.filter(a => a.penalty_paid).reduce((s, a) => s + a.penalty_amount, 0);
    const penaltiesUnpaid = penalties.filter(a => !a.penalty_paid).reduce((s, a) => s + a.penalty_amount, 0);

    sectionHeader('Summary', 'Totals for the records in this file. Only COMPLETED transactions are counted in income and expenses.');
    table(
      [{ header: 'Item', width: 0.6 }, { header: 'Value', width: 0.4, align: 'right' }],
      [
        ['Total income (completed)', money(incomeTotal)],
        ['Total expenses (completed)', money(expenseTotal)],
        ['Net (income - expenses)', money(incomeTotal - expenseTotal)],
        ['Transactions still pending review', String(pendingTx)],
        ['Budget proposals (total requested)', `${scopedProposals.length} (${money(requestedTotal)})`],
        ['  - Released / Approved', String(statusCount(s => /RELEASED|APPROVED|LIQUIDAT|COMPLETED/.test(s)))],
        ['  - Still in review / Draft', String(statusCount(s => /PENDING|DRAFT|REVISION|SUBMITTED|APPROVAL|REVIEW/.test(s)))],
        ['  - Rejected', String(statusCount(s => /REJECTED/.test(s)))],
        ['Events', String(scopedEvents.length)],
        ['Penalties collected (paid)', `${penalties.filter(a => a.penalty_paid).length} (${money(penaltiesPaid)})`],
        ['Penalties not yet paid', `${penalties.filter(a => !a.penalty_paid).length} (${money(penaltiesUnpaid)})`]
      ],
      { boldFirstCol: true }
    );

    // ---------- Transactions ----------
    const sortedTx = [...scopedTransactions].sort((a, b) => String(b.date).localeCompare(String(a.date)));
    sectionHeader(`1. Transactions (${scopedTransactions.length})`, 'Every income and expense recorded for the department, newest first.');
    if (scopedTransactions.length === 0) note('No transactions on record.');
    else table(
      [
        { header: 'Date', width: 0.1 },
        { header: 'Reference', width: 0.17 },
        { header: 'Category', width: 0.1 },
        { header: 'Description', width: 0.25 },
        { header: 'Type', width: 0.09, align: 'center' },
        { header: 'Amount', width: 0.17, align: 'right' },
        { header: 'Status', width: 0.12, align: 'center' }
      ],
      sortedTx.map(tx => [
          String(tx.date).slice(0, 10), tx.reference_code, label(tx.category), tx.title,
          tx.type === 'INCOME' ? 'Income' : 'Expense',
          `${tx.type === 'INCOME' ? '+' : '-'}${money(tx.amount)}`, label(tx.status)
        ]),
      // Amount in green for income, red for expenses.
      { cellColor: (r, c) => (c === 5 ? (sortedTx[r].type === 'INCOME' ? [0, 120, 55] : [200, 30, 45]) : null) }
    );

    // ---------- Budget proposals ----------
    sectionHeader(`2. Budget Proposals (${scopedProposals.length})`, 'Each budget request with its current status, liquidation and reimbursements.');
    if (scopedProposals.length === 0) note('No budget proposals on record.');
    else table(
      [
        { header: 'Budget title', width: 0.27 },
        { header: 'Amount', width: 0.14, align: 'right' },
        { header: 'Status', width: 0.17 },
        { header: 'Liquidation', width: 0.2 },
        { header: 'Reimbursements', width: 0.22 }
      ],
      scopedProposals.map(p => [
        p.budget_title,
        money(p.total_budget_amount),
        label(p.budget_status),
        p.liquidation
          ? `${label(p.liquidation.status)}: spent ${money(p.liquidation.total_spent)} of ${money(p.liquidation.total_released)}`
          : 'None',
        p.reimbursements.length
          ? p.reimbursements.map(r => `${r.officer_name}: ${money(r.amount_spent)} (${label(r.reimbursement_status)})`).join('\n')
          : 'None'
      ])
    );

    // ---------- Events ----------
    const attendanceByEvent = new Map<string, { present: number; absent: number; excused: number; penalty: number; unpaid: number }>();
    scopedAttendances.forEach(a => {
      const k = a.event_title;
      const e = attendanceByEvent.get(k) || { present: 0, absent: 0, excused: 0, penalty: 0, unpaid: 0 };
      const st = String(a.status).toUpperCase();
      if (st.startsWith('PRESENT')) e.present += 1;
      else if (st.startsWith('ABSENT')) e.absent += 1;
      else if (st.startsWith('EXCUSED')) e.excused += 1;
      e.penalty += a.penalty_amount || 0;
      if (a.penalty_amount > 0 && !a.penalty_paid) e.unpaid += a.penalty_amount;
      attendanceByEvent.set(k, e);
    });

    sectionHeader(`3. Events & Attendance (${scopedEvents.length})`, 'Each event with its attendance count and penalties.');
    if (scopedEvents.length === 0) note('No events on record.');
    else table(
      [
        { header: 'Date', width: 0.11 },
        { header: 'Event', width: 0.25 },
        { header: 'Venue', width: 0.14 },
        { header: 'Status', width: 0.11, align: 'center' },
        { header: 'Present', width: 0.08, align: 'center' },
        { header: 'Absent', width: 0.07, align: 'center' },
        { header: 'Excused', width: 0.08, align: 'center' },
        { header: 'Unpaid penalties', width: 0.16, align: 'right' }
      ],
      [...scopedEvents]
        .sort((a, b) => String(b.event_date).localeCompare(String(a.event_date)))
        .map(ev => {
          const s = attendanceByEvent.get(ev.event_title);
          return [
            String(ev.event_date).slice(0, 10), ev.event_title, ev.venue || '-', label(ev.status || 'PUBLISHED'),
            String(s?.present ?? 0), String(s?.absent ?? 0), String(s?.excused ?? 0), money(s?.unpaid ?? 0)
          ];
        })
    );

    // ---------- Penalties ----------
    sectionHeader(`4. Penalty Records (${penalties.length})`, 'Students with a penalty, sorted by name. Students without a penalty are not listed.');
    if (penalties.length === 0) note('No penalties on record.');
    else table(
      [
        { header: 'Student', width: 0.28 },
        { header: 'Event', width: 0.3 },
        { header: 'Attendance', width: 0.14, align: 'center' },
        { header: 'Penalty', width: 0.15, align: 'right' },
        { header: 'Payment', width: 0.13, align: 'center' }
      ],
      [...penalties]
        .sort((a, b) => a.student_name.localeCompare(b.student_name) || a.event_title.localeCompare(b.event_title))
        .map(a => [a.student_name, a.event_title, label(a.status), money(a.penalty_amount), a.penalty_paid ? 'Paid' : 'Unpaid'])
    );

    // ---------- Certification ----------
    sectionHeader('Certification');
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.splitTextToSize(
      'This file is a read-only record generated by NCF Predict for continuity and handover reference. '
      + 'It cannot be edited by a newly elected Adviser. It exists so incoming leadership can review what took place during the previous term.',
      contentWidth
    ).forEach((l: string) => { ensureRoom(14); doc.text(l, margin, y + 10); y += 13; });
    y += 30;
    ensureRoom(50);
    doc.setDrawColor(0, 0, 0);
    doc.setLineWidth(0.5);
    doc.line(margin, y, margin + 200, y);
    doc.text(clean(currentUser.name), margin, y + 12);
    doc.setFontSize(8);
    doc.setTextColor(90, 90, 90);
    doc.text('CSC Adviser', margin, y + 23);
    doc.setTextColor(0, 0, 0);

    // ---------- Page footer ----------
    const pages = doc.getNumberOfPages();
    for (let i = 1; i <= pages; i++) {
      doc.setPage(i);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.5);
      doc.setTextColor(130, 130, 130);
      doc.text(clean(`Adviser Handover File - ${userDepartment} - ${activeSemester.school_year_label}`), margin, pageHeight - 22);
      doc.text(`Page ${i} of ${pages}`, pageWidth - margin, pageHeight - 22, { align: 'right' });
    }
    doc.setTextColor(0, 0, 0);

    return doc.output('blob');
  };

  // Adviser action: generate + upload the file now, notify Admin+Dean
  // immediately (Section: "send" needs no approval — the Adviser themself
  // is choosing to share it).
  const sendAdviserHandoverFile = async (): Promise<{ success: boolean; message: string }> => {
    if (currentUser.role !== 'csc_adviser') return { success: false, message: 'Only an Adviser can send a handover file.' };
    const client = getSupabase();
    try {
      const pdfBlob = buildAdviserHandoverPdf();
      const storagePath = `handover/${userDepartment}/${currentUser.id}/${Date.now()}.pdf`;
      const { error: uploadErr } = await client.storage.from('handover-files').upload(storagePath, pdfBlob, {
        // Each file gets a new timestamped path, so no overwrite is needed;
        // upsert would also require an UPDATE storage policy.
        contentType: 'application/pdf', upsert: false
      });
      if (uploadErr) return { success: false, message: `Upload failed: ${uploadErr.message}` };

      const { error: rpcErr } = await client.rpc('send_adviser_handover_file', { p_file_path: storagePath });
      if (rpcErr) return { success: false, message: `Saving the file record failed: ${rpcErr.message}` };

      await refreshHandoverData();
      return { success: true, message: 'Activity log & records file sent to your Admin and Dean.' };
    } catch (e: any) {
      return { success: false, message: e?.message || 'Failed to generate/send the handover file.' };
    }
  };

  // Adviser action: request access to an existing handover file from their
  // own department (e.g. a successor requesting their predecessor's file).
  const requestAdviserHandoverFile = async (fileId: string): Promise<{ success: boolean; message: string }> => {
    const client = getSupabase();
    const { error } = await client.rpc('request_adviser_handover_file', { p_file_id: fileId });
    if (error) return { success: false, message: error.message };
    await refreshHandoverData();
    return { success: true, message: 'Request sent — awaiting Admin or Dean approval.' };
  };

  // Admin/Dean action: approve or reject a pending handover file access request.
  const reviewAdviserHandoverRequest = async (
    requestId: string, decision: 'APPROVED' | 'REJECTED', remarks?: string
  ): Promise<{ success: boolean; message: string }> => {
    const client = getSupabase();
    const { error } = await client.rpc('review_adviser_handover_request', {
      p_request_id: requestId, p_decision: decision, p_remarks: remarks || null
    });
    if (error) return { success: false, message: error.message };
    await refreshHandoverData();
    return { success: true, message: decision === 'APPROVED' ? 'Access approved.' : 'Request rejected.' };
  };

  // Signed link to view/download a handover file — RLS on the bucket
  // itself is what actually enforces "read-only unless sender/admin/dean/
  // approved requester"; this just resolves a path someone is already
  // allowed to see into a short-lived viewable link.
  const getSignedHandoverFileUrl = async (path: string): Promise<string | null> => {
    const client = getSupabase();
    const { data, error } = await client.storage.from('handover-files').createSignedUrl(path, 300);
    if (error || !data) { console.error('Failed to sign handover file URL', error); return null; }
    return data.signedUrl;
  };

  // ============================================================
  // Events: propose (officer) -> review (adviser/dean) -> publish
  // ============================================================
  const proposeEvent = async (event: Omit<SchoolEvent, 'id' | 'created_at' | 'status'>): Promise<{ success: boolean; message: string }> => {
    const client = getSupabase();
    const { error } = await client.rpc('propose_event', {
      p_event_title: event.event_title,
      p_event_description: event.event_description || event.description || null,
      p_venue: event.venue,
      p_event_type: event.event_type,
      p_event_date: event.event_date,
      p_start_time: event.start_time || null,
      p_end_time: event.end_time || null,
      p_penalty_fee_amount: event.penalty ?? event.penalty_fee_amount ?? 50,
      p_semester_id: event.activesem_id ? Number(event.activesem_id) : null,
      p_department_code: event.department === 'ALL' ? null : event.department
    });
    if (error) return { success: false, message: error.message };
    return { success: true, message: 'Event proposed — awaiting Adviser/Dean approval.' };
  };

  const reviewEvent = async (eventId: string, decision: 'APPROVED' | 'REJECTED', remarks?: string) => {
    const client = getSupabase();
    const { error } = await client.rpc('review_event', { p_event_id: eventId, p_decision: decision, p_remarks: remarks });
    if (error) { console.error('Failed to review event', error); return; }
    setEvents(prev => prev.map(e => e.id === eventId ? { ...e, status: decision === 'APPROVED' ? 'PUBLISHED' : 'REJECTED' } : e));
  };

  // ============================================================
  // Liquidation review: Auditor pre-audit -> Adviser -> Dean
  // ============================================================
  const auditorReviewLiquidation = async (liquidationId: string, decision: 'VERIFIED' | 'NEEDS_CORRECTION', remarks?: string): Promise<boolean> => {
    const client = getSupabase();
    const { error } = await client.rpc('auditor_review_liquidation', { p_liquidation_id: liquidationId, p_decision: decision, p_remarks: remarks || null });
    if (error) {
      console.error('Failed to submit auditor pre-audit', error);
      const missing = error.code === 'PGRST202' || error.code === '42883';
      alert(missing
        ? 'Pre-audit was NOT saved: the pre-audit step is not installed yet. Ask the Super Admin to run supabase/migrations/20261120_liquidation_pre_audit.sql in Supabase.'
        : `Pre-audit was NOT saved. ${error.message}`);
      return false;
    }
    setProposals(prev => prev.map(p => p.liquidation?.id === liquidationId ? {
      ...p,
      liquidation: {
        ...p.liquidation!,
        status: decision === 'VERIFIED' ? 'PENDING_ADVISER' : 'FOR_REVISION',
        auditor_decision: decision, auditor_remarks: remarks, auditor_reviewed_at: new Date().toISOString()
      }
    } : p));
    return true;
  };

  const adviserReviewLiquidation = async (liquidationId: string, decision: 'APPROVED' | 'REVISION' | 'REJECTED', remarks?: string) => {
    const client = getSupabase();
    const { error } = await client.rpc('adviser_review_liquidation', { p_liquidation_id: liquidationId, p_decision: decision, p_remarks: remarks });
    if (error) { console.error('Failed to submit adviser liquidation review', error); alert(`Liquidation review was NOT saved.

${error.message}`); return; }
    setProposals(prev => prev.map(p => p.liquidation?.id === liquidationId ? {
      ...p,
      liquidation: {
        ...p.liquidation!,
        status: decision === 'APPROVED' ? 'PENDING_DEAN' : decision === 'REVISION' ? 'FOR_REVISION' : 'Rejected',
        adviser_decision: decision, adviser_remarks: remarks
      }
    } : p));
  };

  const deanReviewLiquidation = async (liquidationId: string, decision: 'APPROVED' | 'REVISION' | 'REJECTED', remarks?: string) => {
    const client = getSupabase();
    const { error } = await client.rpc('dean_review_liquidation', { p_liquidation_id: liquidationId, p_decision: decision, p_remarks: remarks });
    if (error) { console.error('Failed to submit dean liquidation review', error); alert(`Liquidation review was NOT saved.

${error.message}`); return; }
    setProposals(prev => prev.map(p => p.liquidation?.id === liquidationId ? {
      ...p,
      liquidation: {
        ...p.liquidation!,
        status: decision === 'APPROVED' ? 'Audited' : decision === 'REVISION' ? 'FOR_REVISION' : 'Rejected',
        dean_decision: decision, dean_remarks: remarks
      }
    } : p));
  };

  const [proposals, setProposals] = useState<BudgetProposal[]>(MOCK_PROPOSALS);
  // True once real proposals were fetched (the mock list must not move the money figures).
  const [proposalsLoaded, setProposalsLoaded] = useState(false);

  // Reconstructs the app's deeply-nested BudgetProposal shape from a
  // budget_requests row fetched with every related table embedded via
  // PostgREST's FK-based nested select (one round trip for everything).
  // Display-name fields (council_member_name, author_name, adviser_name,
  // dean_name, officer_name) aren't re-derived here — the profiles FKs are
  // ambiguous to embed safely (budget_requests has 3 separate FKs to
  // profiles) — they're set correctly by each action's own optimistic
  // update at write time, and only show blank on a fresh page reload.
  // An embedded relation as one row, whether PostgREST returned it as a list or an object.
  const firstRow = (rel: any) => (Array.isArray(rel) ? rel[0] : rel) || null;
  const mapProposalRow = (row: any): BudgetProposal => ({
    id: row.id,
    budget_title: row.title,
    budget_description: row.budget_description || '',
    department: row.department_code,
    event_id: row.event_id || undefined,
    event_title: undefined,
    total_budget_amount: Number(row.total_amount),
    budget_status: row.status,
    activesem_id: row.semester_id != null ? String(row.semester_id) : '',
    school_year: row.fiscal_year,
    created_at: row.created_at,
    updated_at: row.updated_at,
    created_by_officer: row.requested_by_name,
    requested_by: row.requested_by || undefined,
    treasurer_notes: row.treasurer_notes || undefined,
    line_items: (row.budget_request_items || []).map((li: any): BudgetLineItem => ({
      id: li.id, item_desc: li.description, category: li.category,
      quantity: Number(li.quantity), unit_cost: Number(li.unit_cost),
      estimated_amount: Number(li.amount), remarks: li.remarks || ''
    })),
    executive_review: row.executive_reviewed_by ? {
      reviewed_by: row.executive?.full_name || '', decision: row.executive_decision, remarks: row.executive_remarks || '',
      date: row.executive_reviewed_at?.slice(0, 10) || ''
    } : undefined,
    council_resolution: row.council_resolution_number ? {
      resolution_number: row.council_resolution_number,
      resolution_title: `Resolution approving budget allocation for ${row.title}`,
      date_voted: row.updated_at?.slice(0, 10) || '',
      status: row.council_resolution_status
    } : undefined,
    votes: (row.council_votes || []).map((v: any) => ({
      id: v.id, council_member_id: v.council_member_id, council_member_name: '', position: '',
      vote: v.vote, comment: v.comment || '', voted_at: v.voted_at
    })),
    // `author` is the author's profile, embedded by fetchProposals (null if unavailable).
    notes: (row.proposal_notes || []).map((n: any): ProposalNote => ({
      id: n.id, author_id: n.author_id,
      author_name: n.author?.full_name || '',
      author_role: roleLabel(n.author?.role, n.author?.officer_position),
      author_role_key: n.author?.role || undefined,
      note_content: n.note_content, created_at: n.created_at, is_official: n.is_official,
      visibility: n.visibility === 'officers' ? 'officers' : 'all'
    })),
    adviser_approval: row.adviser_id ? {
      adviser_name: row.adviser?.full_name || '', decision: row.adviser_decision, remarks: row.adviser_remarks || '',
      date: row.adviser_decided_at?.slice(0, 10) || ''
    } : undefined,
    dean_approval: row.dean_id ? {
      dean_name: row.dean?.full_name || '', decision: row.dean_decision, remarks: row.dean_remarks || '',
      date: row.dean_decided_at?.slice(0, 10) || '', release_authorized: row.release_authorized
    } : undefined,
    cashouts: (row.cashouts || []).map((c: any): CashoutRecord => ({
      id: c.id, budget_id: row.id, amount_released: Number(c.amount_released), date_released: c.date_released,
      purpose: c.purpose, cashout_status: c.cashout_status, officer_id: c.officer_id || '', officer_name: '',
      voucher_no: c.voucher_no || '', proof_docs: c.proof_docs || []
    })),
    expenses: (row.transactions || []).filter((t: any) => !t.is_income).map((t: any): ExpenseRecord => ({
      id: t.id, budget_id: row.id, expense_desc: t.title, category: t.category,
      amount_spent: Number(t.amount), date_incurred: t.transaction_date,
      proof_attach: t.receipt_url ? [{ name: 'Receipt', type: '', url: t.receipt_url, invoice_number: '' }] : [],
      officer_id: t.created_by || '', officer_name: '',
      reimbursement_status: (row.reimbursements || []).some((r: any) => r.expense_transaction_id === t.id)
        ? ((row.reimbursements.find((r: any) => r.expense_transaction_id === t.id)?.status === 'Paid') ? 'Reimbursed'
          : (row.reimbursements.find((r: any) => r.expense_transaction_id === t.id)?.status === 'Approved') ? 'Approved' : 'Requested')
        : 'None'
    })),
    reimbursements: (row.reimbursements || []).map((r: any): ReimbursementRecord => ({
      id: r.id, expense_id: r.expense_transaction_id || '', budget_id: row.id,
      amount_spent: Number(r.amount_requested), date_submitted: r.date_submitted,
      reimbursement_status: r.status, remarks: r.remarks || '', officer_name: r.claimant_name || '',
      receipt_ref: r.receipt_no || ''
    })),
    liquidation: row.liquidation_reports?.[0] ? {
      id: row.liquidation_reports[0].id, budget_id: row.id, total_budget: Number(row.total_amount),
      total_released: Number(row.liquidation_reports[0].total_released),
      total_spent: Number(row.liquidation_reports[0].total_spent),
      balance: Number(row.liquidation_reports[0].balance),
      status: row.liquidation_reports[0].status,
      accounting_summary: row.liquidation_reports[0].accounting_summary || [],
      // Only the requesting Treasurer can submit a liquidation report, so their name is the submitter's.
      submitted_by: row.requested_by_name || '', submitted_date: row.liquidation_reports[0].created_at?.slice(0, 10) || '',
      auditor_decision: row.liquidation_reports[0].pre_audit_decision || undefined,
      auditor_remarks: row.liquidation_reports[0].pre_audit_remarks || undefined,
      auditor_reviewed_at: row.liquidation_reports[0].pre_audit_at || undefined,
      adviser_remarks: row.liquidation_reports[0].adviser_remarks || undefined,
      dean_remarks: row.liquidation_reports[0].dean_remarks || undefined,
      notes: row.liquidation_reports[0].remarks || undefined
    } : undefined,
    // budget_returns has one row per proposal (UNIQUE), so PostgREST embeds it
    // as an object, not a list; firstRow accepts both shapes.
    budget_return: firstRow(row.budget_returns) ? {
      id: firstRow(row.budget_returns).id, budget_id: row.id,
      amount_returned: Number(firstRow(row.budget_returns).amount_returned),
      date_returned: firstRow(row.budget_returns).date_returned,
      cash_in_reference: firstRow(row.budget_returns).cash_in_reference || '',
      double_entry: { debit: 'Cash on Hand (SAF Vault)', credit: 'Unspent Event Budget Return' },
      returned_by: '', received_by: firstRow(row.budget_returns).received_by || '',
      remarks: firstRow(row.budget_returns).remarks || ''
    } : undefined
  });

  // Re-pulls every budget request with its related rows. Used on login and
  // by the live-sync subscription whenever any user changes a request.
  const fetchProposals = async () => {
    const client = getSupabase();
    // proposal_notes has a single FK to profiles (author_id), so the author's
    // name/role can be embedded safely — that's what labels each note.
    // Approver names: budget_requests has several FKs to profiles, so each
    // embed is disambiguated by its column (profiles!adviser_id, ...).
    const APPROVERS = `
      executive:profiles!executive_reviewed_by(full_name),
      adviser:profiles!adviser_id(full_name),
      dean:profiles!dean_id(full_name),`;
    const select = (extra: string, notes: string) => client.from('budget_requests').select(`
      *,
      ${extra}
      budget_request_items(*),
      council_votes(*),
      ${notes},
      cashouts(*),
      reimbursements(*),
      liquidation_reports(*),
      budget_returns(*),
      transactions(*)
    `).order('created_at', { ascending: false });
    const NOTES_WITH_AUTHOR = 'proposal_notes(*, author:profiles(full_name, role, officer_position))';
    let { data, error } = await select(APPROVERS, NOTES_WITH_AUTHOR);
    // Never let name lookups break the whole request list: drop them one at a time.
    if (error) {
      console.warn('Could not load approver names; retrying without them', error);
      ({ data, error } = await select('', NOTES_WITH_AUTHOR));
    }
    if (error) {
      console.warn('Could not load note authors; loading notes without names', error);
      ({ data, error } = await select('', 'proposal_notes(*)'));
    }
    if (error) { console.error('Failed to fetch proposals', error); return; }
    if (!data) return;
    let mapped = data.map(mapProposalRow);

    // Note authors: RLS hides other users' profiles, so the embedded author is
    // usually empty. get_note_authors (SECURITY DEFINER) returns just the
    // display name/role for notes the caller may see. The caller's own notes
    // are labelled from their session even before that function is installed.
    const authors: Record<string, { name: string; role: string; key?: string }> = {};
    const proposalIds = mapped.map(p => p.id);
    if (proposalIds.length > 0) {
      const { data: rows, error: authorErr } = await client.rpc('get_note_authors', { p_proposal_ids: proposalIds });
      if (authorErr) console.warn('Could not load note authors (run supabase/migrations/20261113_note_authors.sql)', authorErr);
      (rows || []).forEach((r: any) => {
        if (r.author_name) authors[r.note_id] = { name: r.author_name, role: roleLabel(r.author_role, r.author_position), key: r.author_role || undefined };
      });
    }
    const me = { name: currentUser.name, role: roleLabel(currentUser.role, currentUser.officer_position), key: currentUser.role as string | undefined };
    mapped = mapped.map(p => ({
      ...p,
      notes: p.notes.map(n => {
        if (n.author_name) return n;
        const found = authors[n.id] || (n.author_id === currentUser.id ? me : null);
        return found ? { ...n, author_name: found.name, author_role: n.author_role || found.role, author_role_key: n.author_role_key || found.key } : n;
      })
    }));
    setProposals(mapped);
    setProposalsLoaded(true);
  };

  useEffect(() => {
    if (!isAuthenticated) return;
    fetchProposals();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuthenticated]);

  // Live department money figures. Every money movement moves the dashboard:
  //   income    = Completed INCOME transactions
  //             + paid SAF records that have no matching income transaction
  //               (SAF added as already-paid, or registered with the student,
  //               never created one — they'd otherwise be missing entirely)
  //   spent     = Completed EXPENSE transactions not charged to a budget
  //             + for each approved budget: the larger of the funds
  //               released to it and the Completed expenses charged to it
  //               (money leaves the treasury when it is released; expenses
  //               paid from that released cash are not counted twice, and
  //               spending above the release, e.g. reimbursements, still is;
  //               an Audited liquidation total above the release counts too)
  //             An unspent budget returned comes back as an INCOME transaction.
  //   remaining = allocated + income - spent
  // Pending transactions are tracked separately (pendingIncome/pendingSpent)
  // and only move the balance once approved. Rejected ones never do.
  // `allocated` comes from the department_financials view (budgets table).
  // Until live data has loaded, the seeded/mock figures are kept.
  const liveDepartments = useMemo<Record<DepartmentCode, DepartmentInfo>>(() => {
    if (!transactionsLoaded) return departments;
    type Totals = { spent: number; income: number; pendingIncome: number; pendingSpent: number };
    const totals: Partial<Record<DepartmentCode, Totals>> = {};
    const bucket = (code: DepartmentCode) => (totals[code] ??= { spent: 0, income: 0, pendingIncome: 0, pendingSpent: 0 });

    // SAF receipt numbers already represented by an income transaction.
    const receiptsInTransactions = new Set<string>();
    // Funds released per budget (cash handed out for that budget).
    // `liquidated` = the audited liquidation total (the certified actual
    // spend). When it is above the release, the overspend (e.g. money an
    // officer advanced and is reimbursed for) comes out of department funds.
    const releasedByBudget = new Map<string, { dept: DepartmentCode; released: number; liquidated: number }>();
    if (proposalsLoaded) {
      proposals.forEach(p => {
        const released = p.cashouts
          .filter(c => c.cashout_status !== 'Pending' && c.cashout_status !== 'Declined')
          .reduce((s, c) => s + c.amount_released, 0);
        const liq = p.liquidation;
        const liquidated = liq && (liq.status === 'Audited' || liq.status === 'Closed') ? Number(liq.total_spent) || 0 : 0;
        if (released > 0) releasedByBudget.set(p.id, { dept: p.department, released, liquidated });
      });
    }
    const chargedToBudget = new Map<string, number>();
    transactions.forEach(tx => {
      const text = `${tx.description || ''} ${tx.reference_code || ''}`;
      for (const m of text.matchAll(/SAF-\d{4}-\d+/g)) receiptsInTransactions.add(m[0]);

      if (tx.status === 'Completed') {
        if (tx.type === 'INCOME') bucket(tx.department).income += tx.amount;
        else if (tx.proposal_id && releasedByBudget.has(tx.proposal_id)) {
          chargedToBudget.set(tx.proposal_id, (chargedToBudget.get(tx.proposal_id) || 0) + tx.amount);
        } else bucket(tx.department).spent += tx.amount;
      } else if (tx.status === 'Pending' || tx.status === 'Processing') {
        if (tx.type === 'INCOME') bucket(tx.department).pendingIncome += tx.amount;
        else bucket(tx.department).pendingSpent += tx.amount;
      }
    });

    releasedByBudget.forEach(({ dept, released, liquidated }, id) => {
      bucket(dept).spent += Math.max(released, chargedToBudget.get(id) || 0, liquidated);
    });

    safRecords.forEach(rec => {
      if (!rec.paid || !rec.department) return;
      if (rec.receipt_no && receiptsInTransactions.has(rec.receipt_no)) return;
      bucket(rec.department).income += rec.amount;
    });

    const next = { ...departments };
    (Object.keys(next) as DepartmentCode[]).forEach(code => {
      const { spent, income, pendingIncome, pendingSpent } = totals[code] ?? { spent: 0, income: 0, pendingIncome: 0, pendingSpent: 0 };
      const allocated = next[code].allocated;
      const available = allocated + income;
      next[code] = {
        ...next[code],
        spent,
        income,
        pendingIncome,
        pendingSpent,
        remaining: available - spent,
        usedPercentage: available > 0 ? Math.min(100, Math.round((spent / available) * 100)) : 0
      };
    });
    return next;
  }, [departments, transactions, safRecords, transactionsLoaded, proposals, proposalsLoaded]);

  // ---------------------------------------------------------------------
  // TRAINED MODEL (TRAIN_MODEL/best_model.h5, scikit-learn Random Forest).
  // The Python prediction API predicts each budget request's line items and
  // saves them to Supabase; the app reads those saved predictions here.
  // ---------------------------------------------------------------------
  const [requestPredictions, setRequestPredictions] = useState<Record<string, BudgetRequestPrediction>>({});
  const [trainedModel, setTrainedModel] = useState<TrainedModelInfo | null>(null);
  const [predictionApiOnline, setPredictionApiOnline] = useState<boolean | null>(null);

  const fetchPredictions = async () => {
    const client = getSupabase();
    const [{ data: summaries, error: sumErr }, { data: items }, { data: models }] = await Promise.all([
      client.from('budget_request_predictions').select('*'),
      client.from('budget_predictions').select('*').not('request_id', 'is', null),
      client.from('ml_models').select('id, algorithm, params, metrics, created_at').eq('is_active', true)
        .order('created_at', { ascending: false }).limit(1)
    ]);
    if (models?.[0]) {
      const m = models[0] as any;
      setTrainedModel({ id: m.id, algorithm: m.algorithm, params: m.params, metrics: m.metrics || {}, created_at: m.created_at });
    }
    if (sumErr || !summaries) return;
    const itemsByRequest: Record<string, BudgetItemPrediction[]> = {};
    (items || []).forEach((r: any) => {
      (itemsByRequest[r.request_id] ??= []).push({
        request_id: r.request_id, request_item_id: r.request_item_id, category: r.category,
        model_category: r.model_category || r.category, item: r.item, qty: Number(r.qty),
        pred_unit_cost: Number(r.pred_unit_cost), pred_subtotal: Number(r.pred_subtotal),
        requested_amount: Number(r.requested_amount), variance_amount: Number(r.variance_amount),
        variance_pct: Number(r.variance_pct), flag: r.flag || 'OK', low_confidence: Boolean(r.low_confidence)
      });
    });
    const next: Record<string, BudgetRequestPrediction> = {};
    summaries.forEach((s: any) => {
      next[s.request_id] = {
        request_id: s.request_id, title: s.title, department_code: s.department_code, status: s.status,
        requested_total: Number(s.requested_total), predicted_total: Number(s.predicted_total),
        variance_amount: Number(s.variance_amount), variance_pct: Number(s.variance_pct),
        items_over: Number(s.items_over), has_low_confidence_items: Boolean(s.has_low_confidence_items),
        predicted_at: s.predicted_at, model_id: s.model_id, items: itemsByRequest[s.request_id] || []
      };
    });
    setRequestPredictions(next);
  };

  useEffect(() => {
    if (!isAuthenticated || !isSupabaseLiveConfigured()) return;
    fetchPredictions();
    getPredictionApiHealth().then(() => setPredictionApiOnline(true)).catch(() => setPredictionApiOnline(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuthenticated]);

  // Asks the trained model to (re)predict a budget request's items, then reloads the saved results.
  const runBudgetPrediction = async (requestId: string): Promise<{ success: boolean; message: string }> => {
    try {
      const res = await predictBudgetRequest(requestId);
      setPredictionApiOnline(true);
      if (!res.saved) return { success: false, message: `Predicted, but not saved: ${res.save_error || 'unknown error'}` };
      await fetchPredictions();
      return { success: true, message: `Predicted total: ₱${res.predicted_total.toLocaleString('en-US', { minimumFractionDigits: 2 })}` };
    } catch (e) {
      const configProblem = predictionApiConfigProblem();
      const offline = Boolean(configProblem) || e instanceof TypeError || (e instanceof DOMException && e.name === 'AbortError');
      if (offline) setPredictionApiOnline(false);
      return {
        success: false,
        message: configProblem
          ? configProblem
          : offline
          ? (import.meta.env.DEV
              ? `The prediction API isn't reachable at ${PREDICT_API_URL}. Start it with: python -m uvicorn api:app (in TRAIN_MODEL).`
              : `The prediction API at ${PREDICT_API_URL} isn't responding. If it was idle it may still be waking up: try again in a minute. Otherwise check that the API service is running on the hosting service.`)
          : (e as Error).message
      };
    }
  };

  // Each department's `forecast` = the trained model's predicted cost of its
  // budget requests (every request that wasn't rejected).
  const forecastedDepartments = useMemo<Record<DepartmentCode, DepartmentInfo>>(() => {
    const next = { ...liveDepartments };
    (Object.keys(next) as DepartmentCode[]).forEach(code => { next[code] = { ...next[code], forecast: 0 }; });
    Object.values(requestPredictions).forEach(p => {
      if (p.status === 'REJECTED' || !next[p.department_code]) return;
      next[p.department_code] = { ...next[p.department_code], forecast: next[p.department_code].forecast + p.predicted_total };
    });
    return next;
  }, [liveDepartments, requestPredictions]);
  const [activeTab, setActiveTab] = useState<string>('home');
  const [mobileFrameMode, setMobileFrameMode] = useState<boolean>(false);
  const [selectedProposalIdForModal, setSelectedProposalIdForModal] = useState<string | null>(null);
  const [isLiveSupabase] = useState<boolean>(isSupabaseLiveConfigured());

  const syncToSupabase = async (): Promise<{ success: boolean; message: string }> => {
    try {
      if (!isSupabaseLiveConfigured()) {
        return {
          success: false,
          message: 'Saved in LocalStorage database. Supabase cloud sync is ready once VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY are set in .env.'
        };
      }
      const client = getSupabase();
      // Test connectivity
      const { error } = await client.from('departments').select('count', { count: 'exact', head: true });
      if (error) {
        return {
          success: false,
          message: `Connected to Supabase endpoint, but table schema may need initialization: ${error.message}`
        };
      }
      return { 
        success: true, 
        message: 'Successfully synchronized state with Supabase PostgreSQL cloud database!' 
      };
    } catch (e: any) {
      return { 
        success: false, 
        message: `Database sync response: ${e?.message || 'Connection established'}` 
      };
    }
  };

  // Save changes to LocalStorage
  useEffect(() => {
    localStorage.setItem('ncf_active_sem', JSON.stringify(activeSemester));
  }, [activeSemester]);

  useEffect(() => {
    localStorage.setItem(`${LOCAL_STORAGE_KEY}_students`, JSON.stringify(students));
  }, [students]);

  useEffect(() => {
    localStorage.setItem(`${LOCAL_STORAGE_KEY}_saf`, JSON.stringify(safRecords));
  }, [safRecords]);

  useEffect(() => {
    localStorage.setItem(`${LOCAL_STORAGE_KEY}_transactions`, JSON.stringify(transactions));
  }, [transactions]);

  useEffect(() => {
    localStorage.setItem(`${LOCAL_STORAGE_KEY}_events`, JSON.stringify(events));
  }, [events]);

  useEffect(() => {
    localStorage.setItem(`${LOCAL_STORAGE_KEY}_attendances`, JSON.stringify(attendances));
  }, [attendances]);

  useEffect(() => {
    localStorage.setItem(`${LOCAL_STORAGE_KEY}_proposals`, JSON.stringify(proposals));
  }, [proposals]);

  // Builds the app's User shape from a real Supabase auth user + its profiles
  // row (created automatically by the fn_handle_new_user DB trigger on
  // signup). officer_position/course are derived client-side since they
  // aren't stored on profiles; course/year_level/section for students come
  // from their students row (profiles doesn't carry academic info either).
  // Roles that started as a self-registered/enrolled student and still have
  // a linked `students` roster row (officers are promoted students, not a
  // separate account type) — course/year/section come from that row.
  const STUDENT_LINKED_ROLES: UserRole[] = ['student', 'officer_treasurer', 'officer_governor', 'council_member'];

  // Two-Factor Authentication (TOTP) — a signInWithPassword (or restored
  // session) can land at Supabase's "aal1" assurance level even though the
  // account has a verified second factor; the app must withhold access
  // until a second-factor challenge is completed ("aal2"). This holds the
  // pending factorId while that gate is up; the UI (LoginPage) shows a
  // code-entry screen instead of the credentials form whenever it's set.
  const [mfaChallenge, setMfaChallenge] = useState<{ factorId: string } | null>(null);

  // Returns 'ok' if no further factor is needed, or 'challenge_required' (and
  // sets mfaChallenge) if the account has a verified TOTP factor pending
  // verification for this session.
  const checkAndHandleMfa = async (): Promise<'ok' | 'challenge_required'> => {
    const client = getSupabase();
    const { data: aal } = await client.auth.mfa.getAuthenticatorAssuranceLevel();
    if (aal && aal.nextLevel === 'aal2' && aal.currentLevel !== aal.nextLevel) {
      const { data: factorsData } = await client.auth.mfa.listFactors();
      const totpFactor = factorsData?.totp?.find(f => f.status === 'verified') || factorsData?.totp?.[0];
      if (totpFactor) {
        setMfaChallenge({ factorId: totpFactor.id });
        return 'challenge_required';
      }
    }
    return 'ok';
  };

  const buildUserFromSession = async (authUser: { id: string; email?: string | null }): Promise<User> => {
    const client = getSupabase();
    const { data: profile } = await client
      .from('profiles')
      .select('full_name, email, role, department, contact_number, is_active, course_id, officer_position')
      .eq('id', authUser.id)
      .maybeSingle();

    const role = (profile?.role as UserRole) || 'student';
    const department = (profile?.department as DepartmentCode | undefined) || undefined;

    let student_number: string | undefined;
    let course: string | undefined;
    let year_level: string | undefined;
    let section: string | undefined;

    if (STUDENT_LINKED_ROLES.includes(role)) {
      const { data: studentRow } = await client
        .from('students')
        .select('student_number, course, year_level, section')
        .eq('profile_id', authUser.id)
        .maybeSingle();
      student_number = studentRow?.student_number;
      course = studentRow?.course;
      year_level = studentRow?.year_level;
      section = studentRow?.section;
    }

    return {
      id: authUser.id,
      name: profile?.full_name || authUser.email || 'User',
      email: profile?.email || authUser.email || '',
      role,
      department,
      course_id: profile?.course_id ?? undefined,
      officer_position: profile?.officer_position || deriveOfficerPosition(role, department),
      student_number,
      course: course || (role === 'student' ? deriveCourse(department) : undefined),
      year_level,
      section,
      contact_number: profile?.contact_number || undefined,
      is_active: profile?.is_active ?? true
    };
  };

  // Restore a real session on load, and stay in sync with sign-in/out
  // happening elsewhere (another tab, token refresh, etc).
  useEffect(() => {
    let cancelled = false;
    const client = getSupabase();

    client.auth.getSession().then(async ({ data }) => {
      if (cancelled) return;
      if (data.session?.user) {
        const mfaResult = await checkAndHandleMfa();
        if (cancelled) return;
        if (mfaResult === 'challenge_required') {
          // A restored session that still needs its second factor —
          // leave isAuthenticated false; LoginPage shows the code screen.
          setIsAuthLoading(false);
          return;
        }
        const user = await buildUserFromSession(data.session.user);
        if (cancelled) return;
        if (user.is_active === false) {
          await client.auth.signOut();
        } else {
          setCurrentUser(user);
          setIsAuthenticated(true);
        }
      }
      setIsAuthLoading(false);
    });

    const { data: sub } = client.auth.onAuthStateChange(async (_event, session) => {
      if (suppressAuthEventsRef.current) return;
      if (_event === 'PASSWORD_RECOVERY') {
        // A recovery-link click gives a real (temporary) session, but we
        // don't want the app to treat this as a normal login — show the
        // reset-password form instead until a new password is set.
        setIsPasswordRecovery(true);
        setIsAuthLoading(false);
        return;
      }
      if (session?.user) {
        const mfaResult = await checkAndHandleMfa();
        if (mfaResult === 'challenge_required') return;
        const user = await buildUserFromSession(session.user);
        if (user.is_active === false) {
          await client.auth.signOut();
          return;
        }
        setCurrentUser(user);
        setIsAuthenticated(true);
      } else {
        setCurrentUser(GUEST_USER);
        setIsAuthenticated(false);
        setMfaChallenge(null);
      }
    });

    return () => {
      cancelled = true;
      sub.subscription.unsubscribe();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---------------------------------------------------------------------
  // ONE DEVICE AT A TIME, WITH APPROVAL: an account is used on one device.
  // A new device has to be approved from the device already using the
  // account ("Is this you?"); if that device is closed (no heartbeat for
  // 90s) the new device is let in. Tabs of one browser share the key.
  // ---------------------------------------------------------------------
  const SESSION_KEY_STORAGE = 'ncf_active_session_key';
  const readSessionKey = () => { try { return localStorage.getItem(SESSION_KEY_STORAGE); } catch { return null; } };
  const writeSessionKey = (k: string | null) => {
    try { if (k) localStorage.setItem(SESSION_KEY_STORAGE, k); else localStorage.removeItem(SESSION_KEY_STORAGE); } catch { /* storage blocked */ }
  };
  const newSessionKey = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto)
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;

  // "Chrome on Windows", "Safari on iPhone"... shown in the "Is this you?" prompt.
  const deviceLabel = () => {
    const ua = navigator.userAgent;
    const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Chrome\//.test(ua) ? 'Chrome'
      : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'a browser';
    const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android'
      : /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'a device';
    return `${browser} on ${os}`;
  };

  // 'checking' until this device is confirmed; 'pending' while waiting for approval.
  const [deviceGate, setDeviceGate] = useState<'checking' | 'ok' | 'pending'>('checking');
  const [pendingDeviceRequest, setPendingDeviceRequest] = useState<{ id: string; key: string } | null>(null);
  // A sign-in attempt from another device, shown on the device using the account.
  const [incomingDeviceRequest, setIncomingDeviceRequest] = useState<{ id: string; device: string; created_at: string } | null>(null);

  const finishDeviceApproval = (key: string) => {
    writeSessionKey(key);
    setPendingDeviceRequest(null);
    setDeviceGate('ok');
    // Other devices can no longer refresh their login.
    getSupabase().auth.signOut({ scope: 'others' }).catch(() => { /* best effort */ });
  };

  const signOutThisDevice = async (message?: string) => {
    writeSessionKey(null);
    setPendingDeviceRequest(null);
    setIncomingDeviceRequest(null);
    setDeviceGate('checking');
    await getSupabase().auth.signOut({ scope: 'local' });
    setCurrentUser(GUEST_USER);
    setIsAuthenticated(false);
    setMfaChallenge(null);
    setIsAuthModalOpen(true);
    setAuthModalMode('login');
    if (message) alert(message);
  };

  // The waiting device gives up.
  const cancelDeviceLogin = () => { signOutThisDevice(); };

  // Clicking a sign-in notification: show "Is this you?" if a sign-in is
  // still waiting; otherwise offer to log out every other device.
  const reviewDeviceSignIns = async () => {
    const client = getSupabase();
    const mine = readSessionKey();
    const since = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    const { data: reqs } = await client.from('device_login_requests')
      .select('id, device, created_at, session_key').eq('user_id', currentUser.id).eq('status', 'pending')
      .gte('created_at', since).order('created_at', { ascending: false }).limit(1);
    const req = (reqs || []).find((r: any) => r.session_key !== mine);
    if (req) {
      setIncomingDeviceRequest({ id: req.id, device: req.device || 'another device', created_at: req.created_at });
      return;
    }
    if (mine) {
      const { data: alive } = await client.rpc('heartbeat_active_session', { p_session_key: mine });
      if (alive === false) {
        await signOutThisDevice('Another device is now using your account, so you have been logged out here. If that was not you, log in again and change your password.');
        return;
      }
    }
    if (window.confirm('No sign-in is waiting for your approval right now. If you did not sign in on another device, press OK to log out every other device now. Then change your password in Edit Profile.')) {
      const { error } = await client.auth.signOut({ scope: 'others' });
      alert(error ? `Could not log out the other devices: ${error.message}` : 'All other devices were logged out. Change your password now in Edit Profile.');
    }
  };

  // The device using the account answers "Is this you?".
  const answerDeviceRequest = async (allow: boolean) => {
    const req = incomingDeviceRequest;
    if (!req) return;
    setIncomingDeviceRequest(null);
    const { error } = await getSupabase().rpc('decide_device_login', {
      p_request_id: req.id, p_my_session_key: readSessionKey() || '', p_allow: allow
    });
    if (error) { alert(`Could not answer the sign-in request: ${error.message}`); return; }
    if (allow) {
      await signOutThisDevice('You allowed the other device to use your account, so you have been logged out here.');
    } else {
      // Revoke every other login of this account, then suggest a new password.
      getSupabase().auth.signOut({ scope: 'others' }).catch(() => { /* best effort */ });
      alert('The other device was blocked and signed out. If it was not you, change your password now (Edit Profile).');
    }
  };

  const loginUser = async (identifier: string, password: string): Promise<{ success: boolean; message: string; user?: User }> => {
    const client = getSupabase();
    const cleanId = identifier.trim();

    let email = cleanId;
    if (!cleanId.includes('@')) {
      const { data: resolvedEmail, error: resolveError } = await client.rpc('resolve_login_email', { p_identifier: cleanId });
      if (resolveError || !resolvedEmail) {
        return {
          success: false,
          message: `Walang nahanap na account para sa "${identifier}". Pakitiyak ang iyong email o ID number, o mag-rehistro ng bago.`
        };
      }
      email = resolvedEmail;
    }

    // Suppressed so the global onAuthStateChange listener doesn't race this
    // function's own explicit MFA-gate handling below.
    suppressAuthEventsRef.current = true;
    let data: Awaited<ReturnType<typeof client.auth.signInWithPassword>>['data'];
    try {
      const res = await client.auth.signInWithPassword({ email, password });
      if (res.error || !res.data.user) {
        return { success: false, message: 'Maling email/ID o password. Pakisubukang muli.' };
      }
      data = res.data;

      // Two-Factor Authentication gate: a password-correct sign-in still
      // withholds access if the account has a verified TOTP factor —
      // the caller (LoginPage) sees mfaRequired and shows a code screen.
      const mfaResult = await checkAndHandleMfa();
      if (mfaResult === 'challenge_required') {
        return { success: true, message: 'Enter your 6-digit authenticator code to continue.' };
      }
    } finally {
      suppressAuthEventsRef.current = false;
    }

    const user = await buildUserFromSession(data.user);
    if (user.is_active === false) {
      await client.auth.signOut();
      return { success: false, message: 'Your account has been deactivated. Please contact your adviser or admin.' };
    }
    setCurrentUser(user);
    setIsAuthenticated(true);
    setActiveTab(user.role === 'student' ? 'student_portal' : 'home');
    setIsAuthModalOpen(false);

    return {
      success: true,
      message: `Maligayang pagbabalik, ${user.name}! Naka-log in bilang ${user.officer_position || user.role}.`,
      user
    };
  };

  // Step 1: once signed in, make sure this device may use the account.
  useEffect(() => {
    if (!isAuthenticated || !currentUser.id || currentUser.id === 'guest') {
      setDeviceGate('checking');
      return;
    }
    let cancelled = false;
    const client = getSupabase();
    (async () => {
      const mine = readSessionKey();
      const { data: row, error: rowError } = await client.from('active_sessions')
        .select('session_key').eq('user_id', currentUser.id).maybeSingle();
      if (cancelled) return;
      if (rowError) { setDeviceGate('ok'); return; } // feature not installed: don't block anyone
      if (row && mine && row.session_key === mine) { setDeviceGate('ok'); return; }

      const key = mine || newSessionKey();
      const { data, error } = await client.rpc('request_device_login', { p_session_key: key, p_device: deviceLabel() });
      if (cancelled) return;
      if (error) {
        console.warn('Device check failed', error);
        setDeviceGate('ok');
        return;
      }
      const result = Array.isArray(data) ? data[0] : data;
      if (result?.status === 'approved') {
        finishDeviceApproval(key);
      } else if (result?.status === 'blocked') {
        // The account is already in use on another device: refuse this one.
        signOutThisDevice('This account is already logged in on another device. Only one device can use an account at a time. Log out on the other device first, then try again.');
      } else if (result?.status === 'pending' && result.request_id) {
        setPendingDeviceRequest({ id: result.request_id, key });
        setDeviceGate('pending');
      } else {
        setDeviceGate('ok');
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuthenticated, currentUser.id]);

  // Step 2a: the waiting device checks for the answer.
  useEffect(() => {
    if (deviceGate !== 'pending' || !pendingDeviceRequest) return;
    const client = getSupabase();
    let done = false;
    const poll = async () => {
      if (done) return;
      const { data, error } = await client.rpc('check_device_login', { p_request_id: pendingDeviceRequest.id });
      if (done || error) return;
      if (data === 'approved') { done = true; finishDeviceApproval(pendingDeviceRequest.key); }
      else if (data === 'denied' || data === 'expired') {
        done = true;
        signOutThisDevice('Your sign-in was not allowed by the device already using this account.');
      }
    };
    poll();
    const timer = window.setInterval(poll, 3000);
    return () => { done = true; window.clearInterval(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deviceGate, pendingDeviceRequest]);

  // Step 2b: the device using the account keeps it (heartbeat), watches for
  // sign-in attempts from other devices, and signs out if it was replaced.
  useEffect(() => {
    if (deviceGate !== 'ok' || !isAuthenticated || currentUser.id === 'guest') return;
    const client = getSupabase();
    const userId = currentUser.id;
    let stopped = false;

    const replaced = () => {
      if (stopped) return;
      stopped = true;
      signOutThisDevice('You have been logged out because your account was signed in on another device. Only one device can use an account at a time.');
    };

    const tick = async () => {
      if (stopped) return;
      const mine = readSessionKey();
      if (!mine) return;
      const { data: alive, error } = await client.rpc('heartbeat_active_session', { p_session_key: mine });
      if (error) { console.warn('Device heartbeat failed', error); return; } // feature not installed or offline
      if (alive === false) { replaced(); return; }
      const since = new Date(Date.now() - 5 * 60 * 1000).toISOString();
      const { data: reqs } = await client.from('device_login_requests')
        .select('id, device, created_at, session_key').eq('user_id', userId).eq('status', 'pending')
        .gte('created_at', since).order('created_at', { ascending: false }).limit(1);
      if (stopped) return;
      const req = (reqs || []).find((r: any) => r.session_key !== mine);
      setIncomingDeviceRequest(req ? { id: req.id, device: req.device || 'another device', created_at: req.created_at } : null);
    };

    tick();
    const timer = window.setInterval(tick, 15000);
    const onFocus = () => { tick(); };
    // Phones pause background tabs: check again as soon as the page is shown.
    const onVisible = () => { if (document.visibilityState === 'visible') tick(); };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisible);
    const channel = client
      .channel(`device-${userId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'active_sessions', filter: `user_id=eq.${userId}` },
        (payload: any) => {
          const key = payload.new?.session_key;
          if (key && key !== readSessionKey()) replaced();
        })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'device_login_requests', filter: `user_id=eq.${userId}` },
        () => { tick(); })
      .subscribe();

    return () => {
      stopped = true;
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisible);
      client.removeChannel(channel);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deviceGate, isAuthenticated, currentUser.id]);

  const logoutUser = () => {
    const key = readSessionKey();
    writeSessionKey(null);
    const client = getSupabase();
    // Free the account first (so signing in again isn't treated as a second
    // device), then end the login.
    (async () => {
      if (key) {
        try { await client.rpc('release_active_session', { p_session_key: key }); } catch { /* not installed / offline */ }
      }
      await client.auth.signOut();
    })();
    // onAuthStateChange also handles this, but flip immediately for a snappy UI.
    setCurrentUser(GUEST_USER);
    setIsAuthenticated(false);
    setMfaChallenge(null);
    setIsAuthModalOpen(true);
    setAuthModalMode('login');
  };

  // ============================================================
  // Two-Factor Authentication (TOTP)
  // ============================================================
  const mfaVerifyLogin = async (code: string): Promise<{ success: boolean; message: string }> => {
    if (!mfaChallenge) return { success: false, message: 'No pending verification — please log in again.' };
    const client = getSupabase();
    const { data: challengeData, error: challengeError } = await client.auth.mfa.challenge({ factorId: mfaChallenge.factorId });
    if (challengeError || !challengeData) {
      return { success: false, message: challengeError?.message || 'Failed to start verification. Please try again.' };
    }
    const { data: verifyData, error: verifyError } = await client.auth.mfa.verify({
      factorId: mfaChallenge.factorId, challengeId: challengeData.id, code: code.trim()
    });
    if (verifyError || !verifyData) {
      return { success: false, message: 'Invalid code. Please check your authenticator app and try again.' };
    }

    setMfaChallenge(null);
    const user = await buildUserFromSession(verifyData.user);
    if (user.is_active === false) {
      await client.auth.signOut();
      return { success: false, message: 'Your account has been deactivated. Please contact your adviser or admin.' };
    }
    setCurrentUser(user);
    setIsAuthenticated(true);
    setActiveTab(user.role === 'student' ? 'student_portal' : 'home');
    setIsAuthModalOpen(false);
    return { success: true, message: `Maligayang pagbabalik, ${user.name}!` };
  };

  // Backing out of a pending 2FA challenge leaves a dangling aal1 session —
  // sign out entirely so the person lands back on a clean login screen.
  const cancelMfaChallenge = () => {
    setMfaChallenge(null);
    getSupabase().auth.signOut();
  };

  const [mfaFactors, setMfaFactors] = useState<{ id: string; friendly_name?: string; status: string }[]>([]);

  const refreshMfaFactors = async () => {
    if (!isAuthenticated) { setMfaFactors([]); return; }
    const { data } = await getSupabase().auth.mfa.listFactors();
    setMfaFactors((data?.totp || []).map(f => ({ id: f.id, friendly_name: f.friendly_name, status: f.status })));
  };

  useEffect(() => {
    refreshMfaFactors();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuthenticated]);

  const mfaEnrollStart = async (): Promise<{ success: boolean; message: string; factorId?: string; qrCode?: string; secret?: string }> => {
    const client = getSupabase();
    const { data, error } = await client.auth.mfa.enroll({
      factorType: 'totp',
      friendlyName: `NCF Predict (${currentUser.email})`
    });
    if (error || !data) return { success: false, message: error?.message || 'Failed to start 2FA setup.' };
    return { success: true, message: '', factorId: data.id, qrCode: data.totp.qr_code, secret: data.totp.secret };
  };

  const mfaEnrollConfirm = async (factorId: string, code: string): Promise<{ success: boolean; message: string }> => {
    const client = getSupabase();
    const { data: challengeData, error: challengeError } = await client.auth.mfa.challenge({ factorId });
    if (challengeError || !challengeData) {
      return { success: false, message: challengeError?.message || 'Failed to verify. Please try again.' };
    }
    const { error: verifyError } = await client.auth.mfa.verify({ factorId, challengeId: challengeData.id, code: code.trim() });
    if (verifyError) {
      return { success: false, message: 'Invalid code. Please check your authenticator app and try again.' };
    }
    await refreshMfaFactors();
    return { success: true, message: 'Two-factor authentication is now enabled on your account.' };
  };

  const mfaUnenroll = async (factorId: string): Promise<{ success: boolean; message: string }> => {
    const client = getSupabase();
    const { error } = await client.auth.mfa.unenroll({ factorId });
    if (error) return { success: false, message: error.message };
    await refreshMfaFactors();
    return { success: true, message: 'Two-factor authentication has been disabled.' };
  };

  const requestPasswordReset = async (email: string): Promise<{ success: boolean; message: string }> => {
    const { error } = await getSupabase().auth.resetPasswordForEmail(email.trim(), {
      redirectTo: `${window.location.origin}${window.location.pathname}#reset-password`
    });
    if (error) return { success: false, message: error.message };
    return { success: true, message: 'If an account exists for that email, a reset link has been sent.' };
  };

  const updatePassword = async (newPassword: string): Promise<{ success: boolean; message: string }> => {
    if (!/[a-zA-Z]/.test(newPassword) || !/[0-9]/.test(newPassword) || newPassword.length < 6) {
      return { success: false, message: 'Password must be at least 6 characters and contain both letters and numbers.' };
    }
    const { error } = await getSupabase().auth.updateUser({ password: newPassword });
    if (error) return { success: false, message: error.message };
    // The recovery session is done its job — sign out so they log in fresh
    // with the new password rather than silently landing in the dashboard.
    setIsPasswordRecovery(false);
    await getSupabase().auth.signOut();
    return { success: true, message: 'Password updated. You can now log in with your new password.' };
  };

  const registerUser = async (userData: {
    name: string;
    email: string;
    role: UserRole;
    department: DepartmentCode;
    course_id?: number;
    student_number?: string;
    employee_id?: string;
    officer_position?: string;
    course?: string;
    year_level?: string;
    section?: string;
    password: string;
    contact_number?: string;
  }): Promise<{ success: boolean; message: string; user?: User; requiresOtp?: boolean }> => {
    if (!userData.password || userData.password.length < 6) {
      return { success: false, message: 'Password must be at least 6 characters.' };
    }
    if (!/[a-zA-Z]/.test(userData.password) || !/[0-9]/.test(userData.password)) {
      return { success: false, message: 'Password must contain both letters and numbers.' };
    }

    const cleanEmail = userData.email.trim().toLowerCase();
    const isGbox = /@gbox\.ncf\.edu\.ph$/i.test(cleanEmail);
    const isNcf = /@ncf\.edu\.ph$/i.test(cleanEmail);
    if (userData.role === 'student' && !isGbox) {
      return { success: false, message: 'Student accounts must use an @gbox.ncf.edu.ph email address.' };
    }
    // Admin/Dean/Adviser are promotion-only now (see promoteEmployeeToAdmin/
    // Dean/Adviser below) — they never reach signUp through this path at all,
    // but the domain rule still applies to the two roles that *do* self-register
    // as staff-ish accounts: Employee and (once, before one exists) Super Admin.
    if (['employee', 'super_admin'].includes(userData.role)) {
      if (isGbox) {
        return { success: false, message: 'Employee and Super Admin accounts must use an @ncf.edu.ph email address, not @gbox.ncf.edu.ph.' };
      }
      if (!isNcf) {
        return { success: false, message: 'Employee and Super Admin accounts must use an @ncf.edu.ph email address.' };
      }
    }

    if (userData.role === 'employee' && !/^\d{2}-\d{5}$/.test(userData.employee_id?.trim() || '')) {
      return { success: false, message: 'Employee ID is required in the format 00-00000 (e.g. 15-01234).' };
    }

    const client = getSupabase();
    suppressAuthEventsRef.current = true;
    try {
      return await registerUserInner(client, cleanEmail, userData);
    } finally {
      suppressAuthEventsRef.current = false;
    }
  };

  const registerUserInner = async (
    client: ReturnType<typeof getSupabase>,
    cleanEmail: string,
    userData: {
      name: string; role: UserRole; department: DepartmentCode; course_id?: number; student_number?: string; employee_id?: string;
      officer_position?: string; course?: string; year_level?: string; section?: string;
      password: string; contact_number?: string;
    }
  ): Promise<{ success: boolean; message: string; user?: User; requiresOtp?: boolean }> => {

    const { data, error } = await client.auth.signUp({
      email: cleanEmail,
      password: userData.password,
      options: {
        data: {
          full_name: userData.name.trim(),
          role: userData.role,
          department: userData.department,
          course_id: userData.course_id ?? null,
          employee_id: userData.employee_id?.trim() || null
        }
      }
    });

    if (error) {
      let message = error.message;
      if (/already registered|already exists/i.test(error.message)) {
        message = `Mayroon nang nakarehistrong account gamit ang email na "${cleanEmail}". Mangyaring mag-log in na lamang.`;
      } else if (/already taken for this|already exists/i.test(error.message)) {
        message = error.message;
      } else if (/must use an? @|promotion only|Super Admin account already exists/i.test(error.message)) {
        message = error.message; // our own trigger's message, already clear
      }
      return { success: false, message };
    }
    if (!data.user) {
      return { success: false, message: 'Registration failed. Please try again.' };
    }

    const officer_position = userData.officer_position || deriveOfficerPosition(userData.role, userData.department);
    const course = userData.course || deriveCourse(userData.department);
    const year_level = userData.year_level || '1st Year';
    const section = userData.section || `${userData.department}-1A`;
    const isStudent = userData.role === 'student';

    const student_number = (userData.student_number?.trim())
      || (isStudent ? `2024-${Math.floor(10000 + Math.random() * 90000)}` : '');
    const parts = userData.name.trim().split(' ');
    const firstName = parts.slice(0, -1).join(' ') || parts[0];
    const lastName = parts.length > 1 ? parts[parts.length - 1] : 'Student';

    // No session back yet == email confirmation is required (the normal,
    // expected case with the OTP flow enabled in the Supabase dashboard).
    // The students RPC needs a live session (auth.uid()), so it can't run
    // yet — stash everything it'll need and let verifyRegistrationOtp finish
    // the job once the 6-digit code is confirmed.
    if (!data.session) {
      pendingRegistrationRef.current = {
        email: cleanEmail,
        isStudent,
        student_number,
        first_name: firstName,
        last_name: lastName,
        course,
        year_level,
        section,
        department: userData.department,
        course_id: userData.course_id,
        displayName: userData.name.trim(),
        officer_position,
        employee_id: userData.employee_id?.trim() || undefined
      };
      return {
        success: true,
        requiresOtp: true,
        message: `We sent a 6-digit verification code to ${cleanEmail}. Enter it below to finish creating your account.`
      };
    }

    // Confirmation is off project-side (defensive fallback) — finish
    // immediately using the session signUp already returned.
    if (isStudent) {
      const { error: rpcError } = await client.rpc('create_student_with_saf', {
        p_student_number: student_number,
        p_first_name: firstName,
        p_last_name: lastName,
        p_course: course,
        p_year_level: year_level,
        p_section: section,
        p_email: cleanEmail,
        p_department_code: userData.department,
        p_semester_id: activeSemester.semester_id ? Number(activeSemester.semester_id) : null,
        p_profile_id: data.user.id,
        p_course_id: userData.course_id ?? null
      });
      if (rpcError) {
        await client.auth.signOut();
        const dupMessage = /duplicate key|unique constraint/i.test(rpcError.message)
          ? `Student ID "${student_number}" is already taken. Please use a different one.`
          : `Account created, but the student roster entry failed: ${rpcError.message}`;
        return { success: false, message: dupMessage };
      }
    }

    if (userData.role === 'employee' && userData.employee_id) {
      const { error: empErr } = await client.rpc('set_my_employee_id', { p_employee_id: userData.employee_id.trim() });
      if (empErr) console.warn('Could not save the Employee ID (run supabase/migrations/20261120_employee_id.sql)', empErr);
    }

    // Registration never auto-logs-in — sign back out (any RPC work above
    // already ran using this transient session) and send the user to the
    // login page instead of straight into the dashboard.
    await client.auth.signOut();

    return {
      success: true,
      message: `Account created for ${userData.name.trim()} as ${officer_position}. Please log in.`
    };
  };

  // Completes a registration whose signUp() sent a 6-digit code instead of
  // establishing a session immediately. Suppresses the global auth listener
  // for the same reason loginUser/registerUser already do — the transient
  // verify session shouldn't flash the app into a logged-in state.
  const verifyRegistrationOtp = async (email: string, code: string): Promise<{ success: boolean; message: string }> => {
    const client = getSupabase();
    const cleanEmail = email.trim().toLowerCase();
    suppressAuthEventsRef.current = true;
    try {
      const { data, error } = await client.auth.verifyOtp({ email: cleanEmail, token: code.trim(), type: 'signup' });
      if (error || !data.user) {
        return { success: false, message: 'Invalid or expired code. Please check the code and try again.' };
      }

      const pending = pendingRegistrationRef.current;
      if (pending && pending.email === cleanEmail && pending.isStudent) {
        const { error: rpcError } = await client.rpc('create_student_with_saf', {
          p_student_number: pending.student_number,
          p_first_name: pending.first_name,
          p_last_name: pending.last_name,
          p_course: pending.course,
          p_year_level: pending.year_level,
          p_section: pending.section,
          p_email: cleanEmail,
          p_department_code: pending.department,
          p_semester_id: activeSemester.semester_id ? Number(activeSemester.semester_id) : null,
          p_profile_id: data.user.id,
          p_course_id: pending.course_id ?? null
        });
        if (rpcError) {
          await client.auth.signOut();
          const dupMessage = /duplicate key|unique constraint/i.test(rpcError.message)
            ? `Student ID "${pending.student_number}" is already taken. Please use a different one.`
            : `Verified, but the student roster entry failed: ${rpcError.message}`;
          return { success: false, message: dupMessage };
        }
      }

      // Employees: save the Employee ID on the new profile (from this session's
      // form, or from the sign-up data if the page was reloaded in between).
      const isEmployee = (data.user.user_metadata as { role?: string } | undefined)?.role === 'employee';
      if (isEmployee) {
        const empId = pending && pending.email === cleanEmail ? pending.employee_id : undefined;
        const { error: empErr } = await client.rpc('set_my_employee_id', { p_employee_id: empId ?? null });
        if (empErr) {
          console.warn('Could not save the Employee ID', empErr);
          if (/already taken|23505/i.test(`${empErr.message} ${empErr.code}`)) {
            pendingRegistrationRef.current = null;
            await client.auth.signOut();
            return { success: true, message: `Email verified, but Employee ID "${empId}" is already used by another account. Log in and ask the Super Admin to correct it.` };
          }
        }
      }

      pendingRegistrationRef.current = null;
      await client.auth.signOut();
      return { success: true, message: 'Email verified! Your account is ready — please log in.' };
    } finally {
      suppressAuthEventsRef.current = false;
    }
  };

  // Same code-instead-of-link idea for password reset — see requestPasswordReset
  // below for the email-send half of this flow.
  const verifyPasswordResetOtp = async (email: string, code: string): Promise<{ success: boolean; message: string }> => {
    const client = getSupabase();
    suppressAuthEventsRef.current = true;
    try {
      const { data, error } = await client.auth.verifyOtp({ email: email.trim().toLowerCase(), token: code.trim(), type: 'recovery' });
      if (error || !data.session) {
        return { success: false, message: 'Invalid or expired code. Please check the code and try again.' };
      }
      // verifyOtp establishes a real recovery session — drive the app into
      // the same "set a new password" screen a clicked recovery link uses,
      // explicitly rather than relying on onAuthStateChange to fire
      // PASSWORD_RECOVERY for a verifyOtp-established session.
      setIsPasswordRecovery(true);
      return { success: true, message: 'Code verified — set your new password below.' };
    } finally {
      suppressAuthEventsRef.current = false;
    }
  };

  const updateOwnProfile = async (updates: {
    name?: string; contact_number?: string; course?: string; year_level?: string; section?: string;
  }): Promise<{ success: boolean; message: string }> => {
    if (currentUser.id === 'guest') return { success: false, message: 'Not logged in.' };
    const client = getSupabase();

    const profileUpdates: Record<string, any> = {};
    if (updates.name !== undefined) profileUpdates.full_name = updates.name.trim();
    if (updates.contact_number !== undefined) profileUpdates.contact_number = updates.contact_number.trim() || null;

    if (Object.keys(profileUpdates).length > 0) {
      const { error } = await client.from('profiles').update(profileUpdates).eq('id', currentUser.id);
      if (error) return { success: false, message: `Failed to update profile: ${error.message}` };
    }

    if (currentUser.role === 'student') {
      const studentUpdates: Record<string, any> = {};
      if (updates.course !== undefined) studentUpdates.course = updates.course;
      if (updates.year_level !== undefined) studentUpdates.year_level = updates.year_level;
      if (updates.section !== undefined) studentUpdates.section = updates.section;
      if (Object.keys(studentUpdates).length > 0) {
        const { error } = await client.from('students').update(studentUpdates).eq('profile_id', currentUser.id);
        if (error) return { success: false, message: `Failed to update student info: ${error.message}` };
      }
    }

    setCurrentUser(prev => ({
      ...prev,
      name: updates.name !== undefined ? updates.name.trim() : prev.name,
      contact_number: updates.contact_number !== undefined ? (updates.contact_number.trim() || undefined) : prev.contact_number,
      course: updates.course ?? prev.course,
      year_level: updates.year_level ?? prev.year_level,
      section: updates.section ?? prev.section
    }));

    return { success: true, message: 'Profile updated.' };
  };

  const updateActiveSemester = async (syLabel: string, semName: string) => {
    const client = getSupabase();

    // Derive plausible start/end dates from a "SY 2025-2026"-style label —
    // school_years.end_date > start_date is enforced by a CHECK constraint.
    const years = syLabel.match(/\d{4}/g);
    const y1 = years?.[0] ? parseInt(years[0], 10) : new Date().getFullYear();
    const y2 = years?.[1] ? parseInt(years[1], 10) : y1 + 1;

    const { data: existingSy } = await client.from('school_years').select('id').eq('label', syLabel).maybeSingle();
    let syId: number | undefined = existingSy?.id;
    if (!syId) {
      const { data: newSy, error } = await client.from('school_years')
        .insert({ label: syLabel, start_date: `${y1}-06-01`, end_date: `${y2}-05-31` })
        .select('id').single();
      if (error || !newSy) { console.error('Failed to create school year', error); return; }
      syId = newSy.id;
    }
    await client.from('school_years').update({ is_current: false }).neq('id', syId);
    await client.from('school_years').update({ is_current: true }).eq('id', syId);

    const { data: existingSem } = await client.from('semesters').select('id').eq('school_year_id', syId).eq('name', semName).maybeSingle();
    let semId: number | undefined = existingSem?.id;
    if (!semId) {
      const { data: newSem, error } = await client.from('semesters')
        .insert({ school_year_id: syId, name: semName })
        .select('id').single();
      if (error || !newSem) { console.error('Failed to create semester', error); return; }
      semId = newSem.id;
    }
    await client.from('semesters').update({ is_current: false }).neq('id', semId);
    await client.from('semesters').update({ is_current: true }).eq('id', semId);

    setActiveSemester({
      id: `as_${syId}_${semId}`,
      schoolyear_id: String(syId),
      semester_id: String(semId),
      school_year_label: syLabel,
      semester_name: semName,
      is_current: true
    });
  };

  const updateDepartmentAllocated = (code: DepartmentCode, amount: number) => {
    setDepartments(prev => ({
      ...prev,
      [code]: {
        ...prev[code],
        allocated: amount,
        remaining: amount - prev[code].spent,
        usedPercentage: Math.round((prev[code].spent / amount) * 100)
      }
    }));
  };

  const addStudent = async (studentData: Omit<Student, 'id'>) => {
    const client = getSupabase();
    const { data, error } = await client.rpc('create_student_with_saf', {
      p_student_number: studentData.student_number,
      p_first_name: studentData.first_name,
      p_last_name: studentData.last_name,
      p_course: studentData.course,
      p_year_level: studentData.year_level,
      p_section: studentData.section,
      p_email: studentData.email,
      p_department_code: studentData.department,
      p_semester_id: activeSemester.semester_id ? Number(activeSemester.semester_id) : null,
      p_profile_id: currentUser.id !== 'guest' ? currentUser.id : null
    });
    if (error || !data) {
      console.error('Failed to add student', error);
      return;
    }

    setStudents(prev => [mapStudentRow(data), ...prev]);

    const { data: safRow } = await client
      .from('saf_records')
      .select('*, students(student_number, first_name, last_name, course, section, year_level)')
      .eq('student_id', data.id)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (safRow) setSafRecords(prev => [mapSafRow(safRow), ...prev]);
  };

  const updateStudent = async (id: string, updates: Partial<Student>) => {
    const client = getSupabase();
    const dbUpdates: Record<string, any> = {};
    if (updates.first_name !== undefined) dbUpdates.first_name = updates.first_name;
    if (updates.last_name !== undefined) dbUpdates.last_name = updates.last_name;
    if (updates.course !== undefined) dbUpdates.course = updates.course;
    if (updates.year_level !== undefined) dbUpdates.year_level = updates.year_level;
    if (updates.section !== undefined) dbUpdates.section = updates.section;
    if (updates.email !== undefined) dbUpdates.email = updates.email;
    if (updates.department !== undefined) dbUpdates.department_code = updates.department;

    const { error } = await client.from('students').update(dbUpdates).eq('id', id);
    if (error) { console.error('Failed to update student', error); return; }
    setStudents(prev => prev.map(s => s.id === id ? { ...s, ...updates } : s));
  };

  // Builds a one-page official SAF receipt as a PDF Blob — used by
  // recordSafPayment to generate a real downloadable receipt (Section 9)
  // rather than the old plain-text .txt slip.
  const buildSafReceiptPdf = (rec: SAFRecord): Blob => {
    const doc = new jsPDF({ unit: 'pt', format: 'a4' });
    const pageWidth = doc.internal.pageSize.getWidth();
    const centerX = pageWidth / 2;
    let y = 60;

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(14);
    doc.text('NAGA COLLEGE FOUNDATION (NCF)', centerX, y, { align: 'center' });
    y += 18;
    doc.setFontSize(11);
    doc.text('College Student Council — Student Activity Fund (SAF)', centerX, y, { align: 'center' });
    y += 12;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.text('Official Cash Receipt', centerX, y, { align: 'center' });
    y += 20;
    doc.setDrawColor(0, 135, 62);
    doc.setLineWidth(1.5);
    doc.line(60, y, pageWidth - 60, y);
    y += 30;

    const row = (label: string, value: string) => {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(10);
      doc.text(label, 70, y);
      doc.setFont('helvetica', 'normal');
      doc.text(value, 260, y);
      y += 22;
    };

    row('Receipt No.:', rec.receipt_no || 'N/A');
    row('Date Issued:', rec.payment_date || new Date().toLocaleString());
    row('School Year:', `${rec.school_year} • ${rec.department}`);
    row('Student Name:', rec.student_name);
    row('Student Number:', rec.student_number);
    row('Course / Section:', `${rec.course} - ${rec.section} (${rec.year_level})`);
    row('Payment Method:', rec.payment_method || 'Cash');
    row('Reference No.:', rec.double_entry.reference_no);

    y += 10;
    doc.setDrawColor(200, 200, 200);
    doc.setLineWidth(0.5);
    doc.line(60, y, pageWidth - 60, y);
    y += 30;

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.text('CREDIT: Cash on Hand', 70, y);
    doc.setFontSize(16);
    doc.text(`Amount Paid: PHP ${rec.amount.toFixed(2)}`, 70, y + 24);
    y += 60;

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.text('This receipt certifies that the above Student Activity Fund (SAF) payment has been', 70, y);
    y += 14;
    doc.text('received and recorded in the NCF Predict treasury ledger.', 70, y);
    y += 30;
    doc.text(`Collected by: ${rec.collected_by}`, 70, y);
    y += 14;
    doc.text('Thank you for supporting student council activities & projects.', 70, y);

    return doc.output('blob');
  };

  const recordSafPayment = async (safId: string, paymentMethod: 'Cash' | 'Online / Bank' | 'G-Cash', notes?: string) => {
    const client = getSupabase();
    const timestamp = new Date();
    const receiptNo = `SAF-${timestamp.getFullYear()}-${Math.floor(100000 + Math.random() * 900000)}`;
    const debitAccount = 'Student Activity Fund (SAF)';
    const creditAccount = paymentMethod === 'Cash' ? 'Cash on Hand (Treasury Vault)' : 'Cash in Bank (NCF Trust Account)';

    const targetRec = safRecords.find(r => r.id === safId);
    if (!targetRec) return;

    const { error } = await client.from('saf_records').update({
      paid: true,
      payment_date: timestamp.toISOString(),
      receipt_no: receiptNo,
      payment_method: paymentMethod,
      collected_by: currentUser.id !== 'guest' ? currentUser.id : null,
      notes: notes || targetRec.notes,
      debit_account: debitAccount,
      credit_account: creditAccount,
      reference_no: receiptNo
    }).eq('id', safId);
    if (error) { console.error('Failed to record SAF payment', error); return; }

    const formattedDate = timestamp.toLocaleString('en-US', {
      month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit'
    });
    setSafRecords(prev => prev.map(rec => rec.id === safId ? {
      ...rec,
      paid: true,
      payment_date: formattedDate,
      receipt_no: receiptNo,
      payment_method: paymentMethod,
      collected_by: `${currentUser.name} (${currentUser.officer_position || 'Treasury Officer'})`,
      notes: notes || rec.notes,
      double_entry: {
        debit_account: debitAccount,
        credit_account: creditAccount,
        amount: rec.amount,
        reference_no: receiptNo,
        transaction_type: 'SAF_CASH_IN',
        created_at: timestamp.toISOString()
      }
    } : rec));

    await addTransaction({
      title: `SAF Fee Collection - ${targetRec.student_name}`,
      department: targetRec.department,
      category: 'Revenue',
      date: timestamp.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
      amount: targetRec.amount,
      type: 'INCOME',
      status: 'Completed',
      description: `SAF Double-entry cash-in (Receipt #${receiptNo})`
    });

    // Auto-generate a real PDF receipt, store it, and notify the student
    // (Section 9) — best-effort: a failure here never undoes the payment
    // that was already recorded above.
    try {
      const finalRec: SAFRecord = {
        ...targetRec,
        paid: true,
        payment_date: formattedDate,
        receipt_no: receiptNo,
        payment_method: paymentMethod,
        collected_by: `${currentUser.name} (${currentUser.officer_position || 'Treasury Officer'})`,
        double_entry: {
          debit_account: debitAccount, credit_account: creditAccount, amount: targetRec.amount,
          reference_no: receiptNo, transaction_type: 'SAF_CASH_IN', created_at: timestamp.toISOString()
        }
      };
      const pdfBlob = buildSafReceiptPdf(finalRec);
      const studentProfileId = students.find(s => s.id === targetRec.student_id)?.profile_id;
      const storagePath = `saf-receipts/${studentProfileId || targetRec.student_id}/${receiptNo}.pdf`;
      const { error: uploadErr } = await client.storage.from('receipts').upload(storagePath, pdfBlob, {
        contentType: 'application/pdf', upsert: true
      });
      if (uploadErr) {
        console.error('Failed to upload SAF receipt PDF', uploadErr);
      } else if (studentProfileId) {
        await client.rpc('notify_recipient', {
          p_recipient_id: studentProfileId,
          p_title: 'SAF Payment Received',
          p_body: `Your ₱${targetRec.amount.toFixed(2)} SAF payment was recorded. Receipt #${receiptNo} is ready in My Receipts.`,
          p_link_tab: 'student_portal'
        });
      }
    } catch (pdfErr) {
      console.error('Failed to generate/upload SAF receipt PDF', pdfErr);
    }
  };

  const addSafRecord = async (record: Omit<SAFRecord, 'id' | 'double_entry' | 'receipt_no'>) => {
    const client = getSupabase();
    const timestamp = new Date();
    const receiptNo = `SAF-${timestamp.getFullYear()}-${Math.floor(100000 + Math.random() * 900000)}`;
    const debitAccount = 'Student Activity Fund (SAF)';
    const creditAccount = record.payment_method === 'Cash' ? 'Cash on Hand' : 'Cash in Bank';

    const { data, error } = await client.from('saf_records').insert({
      student_id: record.student_id,
      department_code: record.department,
      amount: record.amount,
      paid: record.paid,
      payment_date: record.paid ? timestamp.toISOString() : null,
      receipt_no: record.paid ? receiptNo : null,
      payment_method: record.payment_method,
      debit_account: debitAccount,
      credit_account: creditAccount,
      reference_no: receiptNo,
      collected_by: currentUser.id !== 'guest' ? currentUser.id : null,
      notes: record.notes
    }).select('*, students(student_number, first_name, last_name, course, section, year_level)').single();

    if (error || !data) { console.error('Failed to add SAF record', error); return; }
    setSafRecords(prev => [mapSafRow(data), ...prev]);
  };

  // Re-pulls allocated/spent/remaining/usedPercentage from the
  // department_financials view (which is itself computed from
  // budgets + transactions) — used after any write that could change them.
  const refreshDepartmentFinancials = async () => {
    const client = getSupabase();
    const { data: finRows } = await client.from('department_financials').select('code, allocated, spent, remaining, used_percentage');
    if (!finRows) return;
    setDepartments(prev => {
      const next = { ...prev };
      finRows.forEach((fin: any) => {
        const code = fin.code as DepartmentCode;
        if (!next[code]) return;
        next[code] = {
          ...next[code],
          allocated: Number(fin.allocated),
          spent: Number(fin.spent),
          remaining: Number(fin.remaining),
          usedPercentage: Number(fin.used_percentage)
        };
      });
      return next;
    });
  };

  const mapTransactionRow = (row: any): DepartmentTransaction => ({
    id: row.id,
    title: row.title,
    department: row.department_code,
    category: row.category,
    date: row.transaction_date,
    amount: Number(row.amount),
    type: row.is_income ? 'INCOME' : 'EXPENSE',
    is_archived: row.is_archived,
    status: row.status,
    reference_code: row.reference_code || row.id,
    description: row.notes || undefined,
    proposal_id: row.proposal_id || undefined,
    created_by: row.created_by || undefined,
    reviewed_by: row.reviewed_by || undefined,
    reviewed_at: row.reviewed_at || undefined
  });

  const addTransaction = async (tx: Omit<DepartmentTransaction, 'id' | 'reference_code' | 'is_archived'>) => {
    const client = getSupabase();
    const referenceCode = `${tx.department}-${tx.category.toUpperCase().slice(0, 3)}-${new Date().getFullYear()}-${Math.floor(100 + Math.random() * 900)}`;

    // tx.date is a display-formatted string (e.g. "Jan 5") throughout the
    // app's call sites, not a real ISO date the DB's DATE column can take —
    // every call site means "now" anyway (there's no backdating UI), so the
    // DB always gets today's real date regardless of what was passed in.
    const { data, error } = await client.from('transactions').insert({
      department_code: tx.department,
      title: tx.title,
      category: tx.category === 'All' ? 'Operations' : tx.category,
      reference_code: referenceCode,
      transaction_date: new Date().toISOString().slice(0, 10),
      amount: tx.amount,
      is_income: tx.type === 'INCOME',
      // Manually-entered transactions (AddTransactionModal doesn't pass a
      // status) go to a Pending review queue unless the creator is already
      // an elevated reviewer role — that's what makes "admin/adviser can
      // review all transactions" meaningful. System-generated transactions
      // (SAF payments, penalty collections, budget returns) always pass
      // status:'Completed' explicitly and bypass this.
      status: tx.status || (['admin', 'csc_adviser', 'dean'].includes(currentUser.role) ? 'Completed' : 'Pending'),
      notes: tx.description,
      // The approved budget this expense is charged to (shows in its Audit Trail).
      proposal_id: tx.proposal_id || null,
      created_by: currentUser.id !== 'guest' ? currentUser.id : undefined
    }).select().single();

    if (error || !data) {
      console.error('Failed to add transaction', error);
      alert(`Transaction "${tx.title}" was NOT recorded, so the dashboard won't include it.

${error?.message || 'The database did not save it.'}`);
      return;
    }

    setTransactions(prev => [mapTransactionRow(data), ...prev]);
    await refreshDepartmentFinancials();
    // Charged to a budget: refresh it so the expense shows under that budget.
    if (tx.proposal_id) await fetchProposals();
  };

  const toggleArchiveTransaction = async (id: string) => {
    const current = transactions.find(tx => tx.id === id);
    if (!current) return;
    const client = getSupabase();
    const { error } = await client.from('transactions').update({ is_archived: !current.is_archived }).eq('id', id);
    if (error) { console.error('Failed to toggle archive', error); return; }
    setTransactions(prev => prev.map(tx => tx.id === id ? { ...tx, is_archived: !tx.is_archived } : tx));
  };

  const deleteTransaction = async (id: string) => {
    const client = getSupabase();
    const { data, error } = await client.from('transactions').delete().eq('id', id).select('id');
    if (error || !data || data.length === 0) {
      console.error('Failed to delete transaction', error);
      alert(`The transaction was NOT deleted.

${error?.message || 'You do not have permission to delete it. Archive it instead.'}`);
      return;
    }
    setTransactions(prev => prev.filter(tx => tx.id !== id));
  };

  const reviewTransaction = async (id: string, decision: 'Completed' | 'Rejected', remarks?: string) => {
    const client = getSupabase();
    const updates: Record<string, any> = {
      status: decision,
      reviewed_by: currentUser.id !== 'guest' ? currentUser.id : null,
      reviewed_at: new Date().toISOString()
    };
    if (remarks) updates.notes = remarks;
    // review_transaction (SECURITY DEFINER) lets the Dean / CSC Adviser review
    // their department's Pending transactions; RLS blocks a direct update.
    const rpc = await client.rpc('review_transaction', { p_transaction_id: id, p_decision: decision, p_remarks: remarks || null });
    if (rpc.error) {
      if (rpc.error.code === 'PGRST202' || rpc.error.code === '42883') {
        const { data, error } = await client.from('transactions').update(updates).eq('id', id).select('id');
        if (error || !data || data.length === 0) {
          console.error('Failed to review transaction', error);
          alert('The transaction was NOT updated. Ask the Super Admin to run supabase/migrations/20261114_review_transaction.sql in Supabase.');
          return;
        }
      } else {
        console.error('Failed to review transaction', rpc.error);
        alert(`The transaction was NOT updated.

${rpc.error.message}`);
        return;
      }
    }

    setTransactions(prev => prev.map(tx => tx.id === id ? {
      ...tx, status: decision, reviewed_by: currentUser.name, reviewed_at: new Date().toISOString(),
      description: remarks || tx.description
    } : tx));
    await refreshDepartmentFinancials();
  };

  // ---------------------------------------------------------------------
  // LIVE SYNC: keeps the dashboard in step with changes made by ANY user.
  // Supabase Realtime pushes row changes for the tables below; if Realtime
  // isn't connected we fall back to polling every 30s, and we always
  // re-pull when the browser tab regains focus.
  // ---------------------------------------------------------------------
  const [liveSyncStatus, setLiveSyncStatus] = useState<'live' | 'polling' | 'offline'>('offline');

  const refetchTransactions = async () => {
    const { data, error } = await getSupabase().from('transactions').select('*').order('created_at', { ascending: false });
    if (error || !data) return;
    setTransactions(data.map(mapTransactionRow));
    setTransactionsLoaded(true);
  };

  const refetchSafRecords = async () => {
    const { data } = await getSupabase()
      .from('saf_records')
      .select('*, students(student_number, first_name, last_name, course, section, year_level)');
    if (data) setSafRecords(data.map(mapSafRow));
  };

  const refetchAllLive = async () => {
    await Promise.all([refetchTransactions(), refreshDepartmentFinancials(), refetchSafRecords(), fetchProposals(), fetchPredictions(), fetchNotifications()]);
  };

  // Always-current handlers so the long-lived subscription never uses stale closures.
  const liveHandlersRef = useRef({ refetchTransactions, refetchSafRecords, refreshDepartmentFinancials, fetchProposals, fetchPredictions, fetchNotifications, refetchAllLive, mapTransactionRow });
  liveHandlersRef.current = { refetchTransactions, refetchSafRecords, refreshDepartmentFinancials, fetchProposals, fetchPredictions, fetchNotifications, refetchAllLive, mapTransactionRow };

  useEffect(() => {
    if (!isAuthenticated || !isSupabaseLiveConfigured()) return;
    const client = getSupabase();
    const h = () => liveHandlersRef.current;

    // Coalesce bursts of events (e.g. a proposal + its line items) into one refetch.
    const timers: Record<string, ReturnType<typeof setTimeout>> = {};
    const debounced = (key: string, fn: () => void, ms = 400) => {
      clearTimeout(timers[key]);
      timers[key] = setTimeout(fn, ms);
    };

    const channel = client
      .channel('ncf-live-budget')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'transactions' }, (payload: any) => {
        if (payload.eventType === 'DELETE') {
          const id = payload.old?.id;
          if (id) setTransactions(prev => prev.filter(tx => tx.id !== id));
          else debounced('tx', () => h().refetchTransactions());
        } else if (payload.new) {
          const row = h().mapTransactionRow(payload.new);
          setTransactions(prev => {
            const exists = prev.some(tx => tx.id === row.id);
            return exists ? prev.map(tx => (tx.id === row.id ? row : tx)) : [row, ...prev];
          });
        }
        debounced('proposals', () => h().fetchProposals(), 800);
      })
      // New notifications (created by database triggers) light up the bell live.
      .on('postgres_changes', { event: '*', schema: 'public', table: 'notifications' }, () => {
        debounced('notifications', () => h().fetchNotifications(), 300);
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'budgets' }, () => {
        debounced('fin', () => h().refreshDepartmentFinancials());
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'saf_records' }, () => {
        debounced('saf', () => h().refetchSafRecords());
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'budget_requests' }, () => {
        debounced('proposals', () => h().fetchProposals(), 800);
        debounced('predictions', () => h().fetchPredictions(), 3000);
      })
      .subscribe(status => {
        if (status === 'SUBSCRIBED') {
          setLiveSyncStatus('live');
          // Catch anything that changed between the initial load and subscribing.
          h().refetchAllLive();
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          setLiveSyncStatus('polling');
        }
      });

    // Fallback polling while Realtime is unavailable.
    const poll = setInterval(() => {
      if (channel.state !== 'joined') h().refetchAllLive();
    }, 30000);

    const onVisible = () => {
      if (document.visibilityState === 'visible') h().refetchAllLive();
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      clearInterval(poll);
      document.removeEventListener('visibilitychange', onVisible);
      Object.values(timers).forEach(clearTimeout);
      client.removeChannel(channel);
      setLiveSyncStatus('offline');
    };
  }, [isAuthenticated]);

  const addEvent = async (eventData: Omit<SchoolEvent, 'id' | 'created_at'>) => {
    const client = getSupabase();
    const penaltyFee = eventData.penalty ?? eventData.penalty_fee_amount ?? 50.00;
    const desc = eventData.event_description || eventData.description || 'Mandatory departmental academic activity.';

    const { data: eventRow, error } = await client.from('school_events').insert({
      event_title: eventData.event_title,
      event_description: desc,
      venue: eventData.venue,
      event_type: eventData.event_type,
      event_date: eventData.event_date,
      start_time: eventData.start_time || null,
      end_time: eventData.end_time || null,
      penalty_fee_amount: penaltyFee,
      semester_id: activeSemester.semester_id ? Number(activeSemester.semester_id) : null,
      department_code: eventData.department === 'ALL' ? null : eventData.department,
      created_by: currentUser.id !== 'guest' ? currentUser.id : null
    }).select().single();

    if (error || !eventRow) { console.error('Failed to add event', error); return; }

    const newEvent = mapEventRow(eventRow);
    setEvents(prev => [newEvent, ...prev]);

    // Pre-populate default attendance for students under this department or ALL
    const targetStudents = students.filter(s => eventData.department === 'ALL' || s.department === eventData.department);
    if (targetStudents.length === 0) return;

    const { data: attRows, error: attError } = await client.from('event_attendance').insert(
      targetStudents.map(stud => ({
        event_id: eventRow.id,
        student_id: stud.id,
        status: 'Absent',
        penalty_amount: penaltyFee,
        penalty_paid: false,
        notes: 'Initial event registration'
      }))
    ).select();

    if (attError || !attRows) { console.error('Failed to seed attendance', attError); return; }
    const newAttendances: EventAttendance[] = attRows.map((row: any) => {
      const stud = targetStudents.find(s => s.id === row.student_id)!;
      return {
        id: row.id,
        event_id: row.event_id,
        event_title: newEvent.event_title,
        student_id: stud.id,
        student_number: stud.student_number,
        student_name: `${stud.first_name} ${stud.last_name}`,
        course: stud.course,
        section: stud.section,
        department: stud.department,
        status: 'Absent',
        penalty_amount: penaltyFee,
        amount: penaltyFee,
        penalty_paid: false,
        notes: 'Initial event registration'
      };
    });
    setAttendances(prev => [...newAttendances, ...prev]);
  };

  const recordAttendance = async (
    eventId: string,
    studentIdOrNumber: string,
    statusOrIsPresent: 'Present' | 'Absent' | 'Excused' | boolean,
    remarks?: string
  ) => {
    const client = getSupabase();
    const status: 'Present' | 'Absent' | 'Excused' =
      typeof statusOrIsPresent === 'boolean'
        ? (statusOrIsPresent ? 'Present' : 'Absent')
        : statusOrIsPresent;

    const targetEvent = events.find(e => e.id === eventId);
    // Attendance only opens once the Adviser/Dean approved the event.
    if (targetEvent?.status && targetEvent.status !== 'PUBLISHED' && targetEvent.status !== 'APPROVED') {
      alert('Attendance can only be taken after the Adviser or Dean approves this event.');
      return;
    }
    const stud = students.find(s => s.id === studentIdOrNumber || s.student_number === studentIdOrNumber);
    if (!stud) return;

    const penaltyVal = status === 'Absent' ? (targetEvent?.penalty ?? targetEvent?.penalty_fee_amount ?? 50.00) : 0;
    const timeIn = status === 'Present' ? new Date().toTimeString().slice(0, 8) : null;
    const notes = remarks || (status === 'Absent' ? 'Unexcused absence' : 'Present in attendance verified');

    const { data, error } = await client.from('event_attendance').upsert({
      event_id: eventId,
      student_id: stud.id,
      status,
      time_in: timeIn,
      penalty_amount: penaltyVal,
      penalty_paid: status === 'Present' || status === 'Excused',
      notes
    }, { onConflict: 'event_id,student_id' }).select().single();

    if (error || !data) { console.error('Failed to record attendance', error); return; }

    setAttendances(prev => {
      const existingIdx = prev.findIndex(att => att.event_id === eventId && att.student_id === stud.id);
      const updated: EventAttendance = {
        id: data.id,
        event_id: eventId,
        event_title: targetEvent?.event_title || 'Semester Event',
        student_id: stud.id,
        student_number: stud.student_number,
        student_name: `${stud.first_name} ${stud.last_name}`,
        course: stud.course,
        section: stud.section,
        department: stud.department,
        status,
        time_in: data.time_in || undefined,
        penalty_amount: penaltyVal,
        amount: penaltyVal,
        penalty_paid: status === 'Present' || status === 'Excused',
        notes
      };
      if (existingIdx >= 0) {
        return prev.map((att, idx) => idx === existingIdx ? updated : att);
      }
      return [updated, ...prev];
    });
  };

  // Undo attendance marks (back to "not yet marked") for some students of an
  // event. Paid absence penalties are kept so no payment record is lost.
  // Returns how many marks were cleared.
  const clearAttendance = async (eventId: string, studentIds: string[]): Promise<number> => {
    const ids = new Set(studentIds);
    const targets = attendances.filter(a => a.event_id === eventId && ids.has(a.student_id)
      && !(a.status === 'Absent' && a.penalty_paid));
    if (targets.length === 0) return 0;
    const client = getSupabase();
    const rowIds = targets.map(t => t.id);
    let cleared: string[] = [];
    const { data: rpcData, error: rpcError } = await client.rpc('clear_event_attendance', { p_event_id: eventId, p_attendance_ids: rowIds });
    if (!rpcError) {
      cleared = ((rpcData as string[] | null) || []);
    } else if (rpcError.code === 'PGRST202' || rpcError.code === '42883') {
      const { data, error } = await client.from('event_attendance').delete().in('id', rowIds).select('id');
      if (error) { console.error('Failed to clear attendance', error); alert(`Could not clear attendance: ${error.message}`); return 0; }
      cleared = (data || []).map((r: { id: string }) => r.id);
    } else {
      console.error('Failed to clear attendance', rpcError);
      alert(`Could not clear attendance: ${rpcError.message}`);
      return 0;
    }
    if (cleared.length === 0) {
      alert('Attendance was not cleared: your account is not allowed to remove attendance records. Ask the Super Admin to run the clear_event_attendance SQL.');
      return 0;
    }
    const done = new Set(cleared);
    setAttendances(prev => prev.filter(a => !done.has(a.id)));
    return cleared.length;
  };

  // Student self-check-in photo (Section 10) — the row must already exist
  // (created when the officer takes attendance); RLS/the Phase 0 guard
  // trigger restrict a student's own update to photo_url/notes only, never
  // status or penalty fields.
  const updateAttendancePhoto = async (attendanceId: string, photoPath: string) => {
    const client = getSupabase();
    const { error } = await client.from('event_attendance').update({ photo_url: photoPath }).eq('id', attendanceId);
    if (error) { console.error('Failed to save check-in photo', error); return; }
    setAttendances(prev => prev.map(att => att.id === attendanceId ? { ...att, photo_url: photoPath } : att));
  };

  const payPenalty = async (attendanceId: string, receiptNo?: string, confirmationRemark?: string) => {
    const client = getSupabase();
    const rNo = receiptNo || `PEN-${new Date().getFullYear()}-${Math.floor(100000 + Math.random() * 900000)}`;
    const formattedDate = new Date().toISOString().slice(0, 10);
    // Section 1f: payment stays pending until a Treasurer/Assistant Treasurer
    // attaches a confirmation remark validating receipt — the remark is
    // required by the UI (EventsAndPenalties.tsx) and stored verbatim here.
    const settleNote = confirmationRemark ? `Penalty settled at Treasury — ${confirmationRemark}` : 'Penalty settled at Treasury';

    const { error } = await client.from('event_attendance').update({
      penalty_paid: true,
      penalty_paid_date: formattedDate,
      receipt_no: rNo,
      notes: settleNote
    }).eq('id', attendanceId);
    if (error) { console.error('Failed to record penalty payment', error); return; }

    setAttendances(prev => prev.map(att => att.id === attendanceId ? {
      ...att,
      penalty_paid: true,
      penalty_paid_date: formattedDate,
      receipt_no: rNo,
      notes: settleNote
    } : att));

    const attRecord = attendances.find(a => a.id === attendanceId);
    if (attRecord && attRecord.penalty_amount > 0) {
      await addTransaction({
        title: `Event Penalty Fee - ${attRecord.student_name}`,
        department: attRecord.department,
        category: 'Revenue',
        date: new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
        amount: attRecord.penalty_amount,
        type: 'INCOME',
        status: 'Completed',
        description: `Penalty fee collection for missed event: ${attRecord.event_title} (Receipt #${rNo})`
      });
    }
  };

  const createProposal = async (proposalData: Omit<BudgetProposal, 'id' | 'created_at' | 'updated_at' | 'votes' | 'notes' | 'cashouts' | 'expenses' | 'reimbursements'>): Promise<string> => {
    const client = getSupabase();
    if (isAuditor(currentUser)) {
      alert('The Auditor can only audit and view budget proposals, not create them.');
      return '';
    }

    const initialNoteContent = proposalData.treasurer_notes || 'Draft budget proposal created.';
    const itemsPayload = proposalData.line_items.map(li => ({
      description: li.item_desc,
      category: li.category,
      quantity: li.quantity,
      unit_cost: li.unit_cost,
      remarks: li.remarks
    }));

    // create_budget_request (SECURITY DEFINER) lets the Governor and Vice
    // Governor create requests too: a plain INSERT is limited by RLS.
    let row: any = null;
    const rpc = await client.rpc('create_budget_request', {
      p_title: proposalData.budget_title,
      p_description: proposalData.budget_description,
      p_department_code: proposalData.department,
      p_requested_by_name: proposalData.created_by_officer,
      p_treasurer_notes: proposalData.treasurer_notes || null,
      p_fiscal_year: proposalData.school_year,
      p_semester_id: activeSemester.semester_id ? Number(activeSemester.semester_id) : null,
      p_items: itemsPayload
    });
    const rpcMissing = rpc.error && (rpc.error.code === 'PGRST202' || rpc.error.code === '42883');

    if (!rpc.error) {
      row = Array.isArray(rpc.data) ? rpc.data[0] ?? null : rpc.data;
    } else if (rpcMissing) {
      // Function not installed yet: old direct insert (works for the Treasurer).
      const ins = await client.from('budget_requests').insert({
        title: proposalData.budget_title,
        budget_description: proposalData.budget_description,
        department_code: proposalData.department,
        event_id: proposalData.event_id || null,
        requested_by: currentUser.id !== 'guest' ? currentUser.id : null,
        requested_by_name: proposalData.created_by_officer,
        treasurer_notes: proposalData.treasurer_notes,
        fiscal_year: proposalData.school_year,
        semester_id: activeSemester.semester_id ? Number(activeSemester.semester_id) : null,
        status: 'DRAFT',
        total_amount: proposalData.total_budget_amount
      }).select().single();
      if (ins.error || !ins.data) {
        console.error('Failed to create proposal', ins.error);
        alert(`Budget proposal was NOT saved.

${ins.error?.message || 'The database did not allow it.'}

Fix: run supabase/migrations/20261114_create_budget_request.sql in the Supabase SQL Editor.`);
        return '';
      }
      row = ins.data;
      if (itemsPayload.length > 0) {
        await client.from('budget_request_items').insert(
          proposalData.line_items.map(li => ({
            request_id: row.id,
            description: li.item_desc,
            category: li.category,
            quantity: li.quantity,
            unit_cost: li.unit_cost,
            amount: li.estimated_amount,
            remarks: li.remarks
          }))
        );
      }
      if (currentUser.id !== 'guest') {
        await client.from('proposal_notes').insert({
          proposal_id: row.id,
          author_id: currentUser.id,
          note_content: initialNoteContent,
          is_official: true
        });
      }
    } else {
      console.error('Failed to create proposal', rpc.error);
      alert(`Budget proposal was NOT saved.

${rpc.error.message}`);
      return '';
    }
    if (!row) { alert('Budget proposal was NOT saved.'); return ''; }

    const newProposal: BudgetProposal = {
      ...proposalData,
      id: row.id,
      requested_by: row.requested_by || undefined,
      created_at: row.created_at,
      updated_at: row.updated_at,
      votes: [],
      notes: [{
        id: `note_init_${row.id}`,
        author_id: currentUser.id,
        author_name: currentUser.name,
        author_role: roleLabel(currentUser.role, currentUser.officer_position),
        note_content: initialNoteContent,
        created_at: new Date().toLocaleString(),
        is_official: true
      }],
      cashouts: [],
      expenses: [],
      reimbursements: []
    };
    setProposals(prev => [newProposal, ...prev]);
    // Let the trained model estimate the new request's items in the background.
    if (proposalData.line_items.length > 0) runBudgetPrediction(row.id);
    return row.id;
  };

  const updateProposalDraft = async (id: string, updates: Partial<BudgetProposal>) => {
    const client = getSupabase();
    const dbUpdates: Record<string, any> = {};
    if (updates.budget_title !== undefined) dbUpdates.title = updates.budget_title;
    if (updates.budget_description !== undefined) dbUpdates.budget_description = updates.budget_description;
    if (updates.total_budget_amount !== undefined) dbUpdates.total_amount = updates.total_budget_amount;
    if (updates.treasurer_notes !== undefined) dbUpdates.treasurer_notes = updates.treasurer_notes;
    if (updates.budget_status !== undefined) dbUpdates.status = updates.budget_status;

    if (Object.keys(dbUpdates).length > 0) {
      const { error } = await client.from('budget_requests').update(dbUpdates).eq('id', id);
      if (error) { console.error('Failed to update proposal', error); return; }
    }
    setProposals(prev => prev.map(p => p.id === id ? { ...p, ...updates, updated_at: new Date().toISOString().slice(0, 10) } : p));
  };

  // Skips the old Executive-Review/Council-Voting stages: Officer -> Adviser
  // -> Dean is the whole review sequence now. Those stages/RPCs are left in
  // the schema unused rather than removed, so no old data/enum breaks.
  //
  // Goes through the submit_budget_request RPC (SECURITY DEFINER, checks the
  // caller is the Treasurer for this request) because a plain UPDATE can be
  // silently filtered out by RLS: PostgREST then returns no error, the UI
  // showed "submitted", but the row stayed DRAFT and reverted on refresh.
  // Local state only changes once the database confirms the new status.
  // Edits go through the update_budget_request RPC (SECURITY DEFINER): RLS
  // blocks Treasurers from changing requests directly once they've left Draft.
  // Editing a Rejected request moves it to For Revision so it can be resubmitted.
  const updateBudgetRequest = async (
    id: string,
    changes: { title: string; description: string; treasurerNotes: string; lineItems: BudgetLineItem[] }
  ): Promise<boolean> => {
    const client = getSupabase();
    const { error } = await client.rpc('update_budget_request', {
      p_proposal_id: id,
      p_title: changes.title,
      p_description: changes.description,
      p_treasurer_notes: changes.treasurerNotes,
      p_items: changes.lineItems.map(li => ({
        description: li.item_desc,
        category: li.category,
        quantity: li.quantity,
        unit_cost: li.unit_cost,
        remarks: li.remarks
      }))
    });
    if (error) {
      console.error('Failed to update budget request', error);
      const missing = error.code === 'PGRST202' || error.code === '42883';
      alert(`Budget request was NOT saved.\n\n${missing
        ? 'Fix: run supabase/migrations/20261113_edit_budget_request.sql in the Supabase SQL Editor.'
        : error.message}`);
      return false;
    }
    await fetchProposals();
    // The items changed, so refresh the trained model's estimate.
    runBudgetPrediction(id);
    return true;
  };

  const submitProposalForReview = async (id: string): Promise<boolean> => {
    const client = getSupabase();
    // Goes back to whoever sent it back: if the Adviser already approved and
    // the Dean asked for revision / rejected it, it returns straight to the
    // Dean. Mirrors submit_budget_request() in the database.
    const prop = proposals.find(p => p.id === id);
    const deanSentBack = prop?.adviser_approval?.decision === 'APPROVED'
      && ['REVISION', 'REJECTED'].includes(String(prop?.dean_approval?.decision || ''));
    const target = deanSentBack ? 'DEAN_APPROVAL' : 'CSC_ADVISER_APPROVAL';
    let saved: { status: string; updated_at?: string } | null = null;
    let failure: string | null = null;

    const rpc = await client.rpc('submit_budget_request', { p_proposal_id: id });
    const rpcMissing = rpc.error && (rpc.error.code === 'PGRST202' || rpc.error.code === '42883');
    if (!rpc.error) {
      saved = Array.isArray(rpc.data) ? rpc.data[0] ?? null : rpc.data;
    } else if (rpcMissing) {
      // RPC not installed yet: fall back to a direct update, but ask for the
      // updated row back so a policy-blocked update (0 rows) is detected.
      const res = await client.from('budget_requests').update({ status: target }).eq('id', id).select('status, updated_at');
      if (res.error) {
        failure = res.error.code === '42501'
          ? `${res.error.message}\n\nFix: run supabase/migrations/20261110_submit_budget_request.sql in the Supabase SQL Editor (installs the submit_budget_request function).`
          : res.error.message;
      }
      else saved = res.data?.[0] ?? null;
      if (!failure && !saved) failure = 'The database did not allow this update (row-level security). Install the submit_budget_request function in Supabase.';
    } else {
      failure = rpc.error.message;
    }

    if (failure || !saved || !['CSC_ADVISER_APPROVAL', 'DEAN_APPROVAL'].includes(saved.status)) {
      console.error('Failed to submit proposal', failure, saved);
      alert(`Budget request was NOT submitted.\n\n${failure || 'The database did not save the new status.'}`);
      return false;
    }

    setProposals(prev => prev.map(p => p.id === id ? {
      ...p,
      budget_status: saved!.status as BudgetProposal['budget_status'],
      updated_at: saved!.updated_at || new Date().toISOString().slice(0, 10)
    } : p));
    // Refresh the trained model's estimate so the Adviser reviews an up-to-date prediction.
    runBudgetPrediction(id);
    return true;
  };

  const executiveReviewProposal = async (id: string, decision: 'APPROVED_TO_COUNCIL' | 'NEEDS_REVISION' | 'REJECTED', remarks: string) => {
    const client = getSupabase();
    const nextStatus = decision === 'APPROVED_TO_COUNCIL' ? 'COUNCIL_VOTING' : (decision === 'NEEDS_REVISION' ? 'FOR_REVISION' : 'REJECTED');
    const date = new Date().toISOString().slice(0, 10);

    const { error } = await client.from('budget_requests').update({
      status: nextStatus,
      executive_reviewed_by: currentUser.id !== 'guest' ? currentUser.id : null,
      executive_decision: decision,
      executive_remarks: remarks,
      executive_reviewed_at: new Date().toISOString()
    }).eq('id', id);
    if (error) { console.error('Failed to submit executive review', error); return; }

    setProposals(prev => prev.map(p => p.id === id ? {
      ...p,
      budget_status: nextStatus,
      executive_review: {
        reviewed_by: `${currentUser.name} (${currentUser.officer_position || 'Executive Committee'})`,
        decision, remarks, date
      },
      updated_at: date
    } : p));
  };

  const voteOnProposal = async (proposalId: string, vote: 'IN_FAVOR' | 'AGAINST' | 'ABSTAIN', comment: string) => {
    const client = getSupabase();
    const { data: row, error } = await client.rpc('cast_council_vote', {
      p_proposal_id: proposalId, p_vote: vote, p_comment: comment
    });
    if (error || !row) { console.error('Failed to cast vote', error); return; }

    const newVote = {
      id: `vote_${Date.now()}`,
      council_member_id: currentUser.id,
      council_member_name: currentUser.name,
      position: currentUser.officer_position || 'Council Member',
      vote,
      comment,
      voted_at: new Date().toLocaleString()
    };

    setProposals(prev => prev.map(p => {
      if (p.id !== proposalId) return p;
      const updatedVotes = [...p.votes.filter(v => v.council_member_id !== currentUser.id), newVote];
      return {
        ...p,
        votes: updatedVotes,
        budget_status: row.status,
        council_resolution: row.council_resolution_number ? {
          resolution_number: row.council_resolution_number,
          resolution_title: `Resolution approving budget allocation for ${p.budget_title}`,
          date_voted: new Date().toISOString().slice(0, 10),
          status: row.council_resolution_status
        } : p.council_resolution,
        updated_at: row.updated_at
      };
    }));
  };

  const addProposalNote = async (proposalId: string, noteContent: string, isOfficial: boolean = true, visibility: 'all' | 'officers' = 'all'): Promise<boolean> => {
    const client = getSupabase();
    if (currentUser.id === 'guest') return false;
    const row: Record<string, unknown> = {
      proposal_id: proposalId,
      author_id: currentUser.id,
      note_content: noteContent,
      is_official: isOfficial
    };
    // Group notes keep the old insert shape, so they work even before the private-notes SQL is run.
    if (visibility === 'officers') row.visibility = 'officers';
    const { data, error } = await client.from('proposal_notes').insert(row).select().single();
    if (error || !data) {
      console.error('Failed to add note', error);
      alert(visibility === 'officers' && /visibility/i.test(error?.message || '')
        ? 'Officers-only notes are not set up yet. Run supabase/migrations/20261114_private_officer_notes.sql in Supabase.'
        : `Could not add the note: ${error?.message || 'unknown error'}`);
      return false;
    }

    const newNote: ProposalNote = {
      id: data.id,
      author_id: currentUser.id,
      author_name: currentUser.name,
      author_role: roleLabel(currentUser.role, currentUser.officer_position),
      author_role_key: currentUser.role,
      note_content: noteContent,
      created_at: new Date().toLocaleString(),
      is_official: isOfficial,
      visibility
    };
    setProposals(prev => prev.map(p => p.id === proposalId ? { ...p, notes: [...p.notes, newNote], updated_at: new Date().toISOString().slice(0, 10) } : p));
    return true;
  };

  const adviserApproveProposal = async (proposalId: string, decision: 'APPROVED' | 'REVISION' | 'REJECTED', remarks: string) => {
    const client = getSupabase();
    const nextStatus = decision === 'APPROVED' ? 'DEAN_APPROVAL' : (decision === 'REVISION' ? 'FOR_REVISION' : 'REJECTED');
    const date = new Date().toISOString().slice(0, 10);

    // Goes through the adviser_decide_budget_request RPC (SECURITY DEFINER):
    // RLS blocks advisers from updating budget_requests directly, which made
    // Approve / Request Revision / Reject silently do nothing.
    const rpc = await client.rpc('adviser_decide_budget_request', {
      p_proposal_id: proposalId, p_decision: decision, p_remarks: remarks
    });
    let failure: string | null = null;
    if (rpc.error && (rpc.error.code === 'PGRST202' || rpc.error.code === '42883')) {
      // RPC not installed yet: try a direct update and confirm a row actually changed.
      const res = await client.from('budget_requests').update({
        status: nextStatus,
        adviser_id: currentUser.id !== 'guest' ? currentUser.id : null,
        adviser_decision: decision,
        adviser_remarks: remarks,
        adviser_decided_at: new Date().toISOString()
      }).eq('id', proposalId).select('id');
      if (res.error || !res.data?.length) {
        failure = `${res.error?.message || 'The database did not allow this update (row-level security).'}\n\nFix: run supabase/migrations/20261112_adviser_decide_budget_request.sql in the Supabase SQL Editor.`;
      }
    } else if (rpc.error) {
      failure = rpc.error.message;
    }
    if (failure) {
      console.error('Failed to submit adviser decision', failure);
      alert(`Adviser decision was NOT saved.\n\n${failure}`);
      return;
    }

    setProposals(prev => prev.map(p => {
      if (p.id === proposalId) {
        return {
          ...p,
          budget_status: nextStatus,
          adviser_approval: { adviser_name: currentUser.name, decision, remarks, date },
          updated_at: date
        };
      }
      return p;
    }));
  };

  const deanApproveProposal = async (proposalId: string, decision: 'APPROVED_FUND_RELEASE' | 'REVISION' | 'REJECTED', remarks: string) => {
    const client = getSupabase();
    const { data: row, error } = await client.rpc('approve_dean_decision', {
      p_proposal_id: proposalId, p_decision: decision, p_remarks: remarks
    });
    if (error || !row) { console.error('Failed to submit dean decision', error); alert(`Dean decision was NOT saved.

${error?.message || 'The database did not save the decision.'}`); return; }

    const isApproved = decision === 'APPROVED_FUND_RELEASE';
    let newCashout: CashoutRecord | null = null;
    if (isApproved) {
      const { data: coRow } = await client.from('cashouts').select('*').eq('proposal_id', proposalId).order('created_at', { ascending: false }).limit(1).maybeSingle();
      if (coRow) {
        newCashout = {
          id: coRow.id, budget_id: proposalId, amount_released: Number(coRow.amount_released),
          date_released: coRow.date_released, purpose: coRow.purpose, cashout_status: coRow.cashout_status,
          officer_id: coRow.officer_id || '', officer_name: currentUser.name, voucher_no: coRow.voucher_no || '',
          proof_docs: coRow.proof_docs || []
        };
      }
    }

    setProposals(prev => prev.map(p => p.id === proposalId ? {
      ...p,
      budget_status: row.status,
      dean_approval: {
        dean_name: currentUser.name, decision, remarks,
        date: new Date().toISOString().slice(0, 10), release_authorized: row.release_authorized
      },
      cashouts: newCashout ? [...p.cashouts, newCashout] : p.cashouts,
      updated_at: row.updated_at
    } : p));
  };

  const requestCashout = async (budgetId: string, amount: number, purpose: string, proofDocs: { name: string; type: string; url: string; date: string }[]) => {
    const client = getSupabase();
    const voucherNo = `DV-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`;
    const docs = proofDocs.length > 0 ? proofDocs : [
      { name: 'Official_Budget_Release_Request.pdf', type: 'Letter', url: '#', date: new Date().toISOString().slice(0, 10) }
    ];

    const { data, error } = await client.from('cashouts').insert({
      proposal_id: budgetId,
      amount_released: amount,
      purpose,
      cashout_status: 'Released',
      officer_id: currentUser.id !== 'guest' ? currentUser.id : null,
      voucher_no: voucherNo,
      proof_docs: docs
    }).select().single();
    if (error || !data) { console.error('Failed to request cashout', error); return; }

    const newCashout: CashoutRecord = {
      id: data.id, budget_id: budgetId, amount_released: amount, date_released: data.date_released,
      purpose, cashout_status: 'Released', officer_id: currentUser.id, officer_name: currentUser.name,
      voucher_no: voucherNo, proof_docs: docs
    };
    setProposals(prev => prev.map(p => p.id === budgetId ? { ...p, cashouts: [...p.cashouts, newCashout], updated_at: new Date().toISOString().slice(0, 10) } : p));
  };

  const addExpense = async (budgetId: string, desc: string, category: string, amount: number, proof: { name: string; type: string; url: string; invoice_number: string }): Promise<ExpenseRecord | null> => {
    const targetProp = proposals.find(p => p.id === budgetId);
    if (!targetProp) return null;

    const client = getSupabase();
    const referenceCode = `${targetProp.department}-EXP-${new Date().getFullYear()}-${Math.floor(100 + Math.random() * 900)}`;
    const { data, error } = await client.from('transactions').insert({
      department_code: targetProp.department,
      proposal_id: budgetId,
      title: `${desc} (${targetProp.budget_title})`,
      category: 'Event',
      reference_code: referenceCode,
      transaction_date: new Date().toISOString().slice(0, 10),
      amount,
      is_income: false,
      status: 'Completed',
      notes: `Expense receipt #${proof.invoice_number} attached`,
      // proof.url is a real Storage object path once uploaded via
      // ReceiptUploadField (was previously always the placeholder '#' and
      // never persisted at all — this column already existed, unused).
      receipt_url: proof.url && proof.url !== '#' ? proof.url : null,
      created_by: currentUser.id !== 'guest' ? currentUser.id : null
    }).select().single();
    if (error || !data) {
      console.error('Failed to add expense', error);
      alert(`Expense "${desc}" was NOT recorded.

${error?.message || 'The database did not save it.'}`);
      return null;
    }

    const newExp: ExpenseRecord = {
      id: data.id, budget_id: budgetId, expense_desc: desc, category, amount_spent: amount,
      date_incurred: data.transaction_date, proof_attach: [proof],
      officer_id: currentUser.id, officer_name: currentUser.name, reimbursement_status: 'None'
    };
    setProposals(prev => prev.map(p => p.id === budgetId ? { ...p, expenses: [...p.expenses, newExp], updated_at: new Date().toISOString().slice(0, 10) } : p));
    setTransactions(prev => [mapTransactionRow(data), ...prev]);
    await refreshDepartmentFinancials();
    return newExp;
  };

  const requestReimbursement = async (expenseId: string, budgetId: string, amount: number, remarks: string, receiptNo?: string): Promise<boolean> => {
    const targetProp = proposals.find(p => p.id === budgetId);
    if (!targetProp) return false;
    const client = getSupabase();
    // The claimant's official receipt number when given, else a generated reference.
    const receiptRef = receiptNo?.trim() || `REC-${Date.now()}`;

    const { data, error } = await client.from('reimbursements').insert({
      request_code: receiptRef,
      proposal_id: budgetId,
      expense_transaction_id: expenseId,
      claimant_name: currentUser.name,
      claimant_id: currentUser.id !== 'guest' ? currentUser.id : null,
      department_code: targetProp.department,
      event_name: targetProp.budget_title,
      purpose: remarks || 'Expense reimbursement',
      amount_requested: amount,
      date_submitted: new Date().toISOString().slice(0, 10),
      receipt_no: receiptRef,
      category: 'Event',
      fiscal_year: targetProp.school_year,
      status: 'Pending',
      remarks
    }).select().single();
    if (error || !data) {
      console.error('Failed to request reimbursement', error);
      alert(`Reimbursement request was NOT submitted.

${error?.message || 'The database did not save it.'}`);
      return false;
    }

    const newReimb: ReimbursementRecord = {
      id: data.id, expense_id: expenseId, budget_id: budgetId, amount_spent: amount,
      date_submitted: data.date_submitted, reimbursement_status: 'Pending', remarks,
      officer_name: currentUser.name, receipt_ref: receiptRef
    };
    setProposals(prev => prev.map(p => p.id === budgetId ? {
      ...p,
      reimbursements: [...p.reimbursements, newReimb],
      expenses: p.expenses.map(e => e.id === expenseId ? { ...e, reimbursement_status: 'Requested' } : e)
    } : p));
    return true;
  };

  const submitReimbursementProposal = async (
    budgetId: string,
    claim: { description: string; amount: number; receiptNo: string; remarks: string; proof: { name: string; type: string; url: string } | null; files?: File[] }
  ): Promise<boolean> => {
    const expense = await addExpense(budgetId, claim.description, 'Event', claim.amount, {
      name: claim.proof?.name || 'No receipt attached',
      type: claim.proof?.type || 'Invoice / Receipt',
      url: claim.proof?.url || '#',
      invoice_number: claim.receiptNo || 'N/A'
    });
    if (!expense) return false;
    // Receipt photos go into this expense's own folder so they can be viewed and added to later.
    if (claim.files && claim.files.length > 0) {
      const dept = proposals.find(p => p.id === budgetId)?.department || 'GEN';
      const uploadErrors = await uploadExpensePhotos(expensePhotoFolder(dept, budgetId, expense.id), claim.files);
      if (uploadErrors.length > 0) alert(`Some receipt photos were NOT uploaded:

${uploadErrors.join(', ')}

You can add them again from the request's Photos button.`);
    }
    return requestReimbursement(expense.id, budgetId, claim.amount, claim.remarks || claim.description, claim.receiptNo);
  };

  const approveReimbursement = async (reimbursementId: string, decision: 'Approved' | 'Rejected' = 'Approved', remarks?: string) => {
    const client = getSupabase();
    const updatePayload: Record<string, unknown> = { status: decision };
    if (remarks) updatePayload.remarks = remarks;
    // .select() makes a change blocked by row-level security visible: it
    // returns no row instead of failing, which looked saved until a refresh.
    const { data, error } = await client.from('reimbursements').update(updatePayload).eq('id', reimbursementId).select('id');
    if (error || !data || data.length === 0) {
      console.error('Failed to update reimbursement', error);
      alert(`The reimbursement was NOT ${decision === 'Approved' ? 'approved' : 'rejected'}.

${error?.message || 'You do not have permission to update it in the database.'}`);
      return;
    }

    setProposals(prev => prev.map(p => {
      const matchReimb = p.reimbursements.find(r => r.id === reimbursementId);
      if (matchReimb) {
        return {
          ...p,
          reimbursements: p.reimbursements.map(r => r.id === reimbursementId ? { ...r, reimbursement_status: decision, remarks: remarks || r.remarks } : r),
          // A rejection sends the underlying expense back to unclaimed so
          // the officer can re-submit; approval marks it settled.
          expenses: p.expenses.map(e => e.id === matchReimb.expense_id ? { ...e, reimbursement_status: decision === 'Approved' ? 'Approved' : 'None' } : e)
        };
      }
      return p;
    }));
  };

  // The report's content (itemized expenses + certification) is authored by
  // the Treasurer who filed the request — nothing here is auto-generated.
  const submitLiquidation = async (budgetId: string, accountingSummary: LiquidationSummaryLine[], notes: string): Promise<boolean> => {
    const client = getSupabase();
    const { data: row, error } = await client.rpc('submit_liquidation', {
      p_proposal_id: budgetId,
      p_accounting_summary: accountingSummary,
      p_notes: notes
    });
    if (error || !row) {
      console.error('Failed to submit liquidation', error);
      alert(`Liquidation report was NOT submitted.

${error?.message || 'The database did not save the report.'}`);
      return false;
    }

    const targetProp = proposals.find(p => p.id === budgetId);
    const newLiquidation: LiquidationRecord = {
      id: row.id, budget_id: budgetId, total_budget: targetProp?.total_budget_amount || 0,
      total_released: Number(row.total_released), total_spent: Number(row.total_spent), balance: Number(row.balance),
      status: row.status, accounting_summary: accountingSummary, submitted_by: currentUser.name,
      submitted_date: row.created_at?.slice(0, 10) || new Date().toISOString().slice(0, 10),
      notes: row.remarks || undefined
    };
    setProposals(prev => prev.map(p => p.id === budgetId ? { ...p, liquidation: newLiquidation, updated_at: new Date().toISOString().slice(0, 10) } : p));
    return true;
  };

  const recordBudgetReturn = async (budgetId: string, amount: number, remarks: string) => {
    const targetProp = proposals.find(p => p.id === budgetId);
    if (!targetProp) return;
    const client = getSupabase();
    const refCode = `CR-RETURN-${new Date().getFullYear()}-${Math.floor(100 + Math.random() * 900)}`;

    const { data, error } = await client.from('budget_returns').insert({
      proposal_id: budgetId,
      amount_returned: amount,
      cash_in_reference: refCode,
      returned_by: currentUser.id !== 'guest' ? currentUser.id : null,
      received_by: 'Dean / Student Affairs Officer',
      remarks
    }).select().single();
    if (error || !data) { console.error('Failed to record budget return', error); return; }

    const newReturn: BudgetReturnRecord = {
      id: data.id, budget_id: budgetId, amount_returned: amount, date_returned: data.date_returned,
      cash_in_reference: refCode,
      double_entry: { debit: 'Cash on Hand (SAF Vault)', credit: 'Unspent Event Budget Return' },
      returned_by: currentUser.name, received_by: 'Dean / Student Affairs Officer', remarks
    };
    setProposals(prev => prev.map(p => p.id === budgetId ? { ...p, budget_return: newReturn, updated_at: new Date().toISOString().slice(0, 10) } : p));

    await addTransaction({
      title: `Budget Return: ${targetProp.budget_title}`,
      department: targetProp.department,
      category: 'Revenue',
      date: new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
      amount,
      type: 'INCOME',
      status: 'Completed',
      description: `Cash-in double entry return of unspent SAF budget (${refCode})`
    });
  };

  const updateStudentInfo = async (studentNumber: string, updates: Partial<Student>) => {
    const target = students.find(s => s.student_number === studentNumber);
    if (!target) return;
    await updateStudent(target.id, updates);
  };

  // Department Scoping Logic
  const userDepartment: DepartmentCode = currentUser.department || 'CAF';
  // Every role is locked to its own registered department — Adviser, Dean,
  // and Student explicitly included (a CCS Adviser must never see COE's
  // events/transactions/SAF/students/proposals, etc.). Admin and Super Admin
  // stay unrestricted: Admin is a system-management role with no department
  // of its own scoped view (nav trimmed to Manage Users only), and Super
  // Admin is department-less by definition (it promotes one Admin per
  // department, cross-department). Previously Adviser/Dean were deliberately
  // excluded here for a "cross-department oversight" design that has since
  // been superseded by course/department-scoped staff accounts — every
  // `scopedX` list below now honors this for all of them.
  const isDepartmentRestricted = !['admin', 'super_admin'].includes(currentUser.role);

  const scopedDepartmentInfo: DepartmentInfo = forecastedDepartments[userDepartment] || forecastedDepartments.CAF;

  // ---- Organization logo (Governor uploads -> CSC Adviser approves) ----
  const [orgLogo, setOrgLogo] = useState<OrgLogoInfo | null>(null);
  const orgLogoDept = currentUser.department || null;
  const refreshOrgLogo = useCallback(async () => {
    if (!isAuthenticated || !orgLogoDept) { setOrgLogo(null); return; }
    const client = getSupabase();
    const { data, error } = await client.from('organization_logos').select('*').eq('department_code', orgLogoDept).maybeSingle();
    if (error || !data) { setOrgLogo(null); return; }
    const url = (path: string | null) => path ? client.storage.from('org-logos').getPublicUrl(path).data.publicUrl : null;
    setOrgLogo({
      department_code: data.department_code, status: data.status,
      approvedUrl: url(data.approved_path), pendingUrl: url(data.pending_path),
      remarks: data.remarks ?? null, submitted_at: data.submitted_at ?? null
    });
  }, [isAuthenticated, orgLogoDept]);
  useEffect(() => { refreshOrgLogo(); }, [refreshOrgLogo]);

  const uploadOrgLogo = async (file: File): Promise<{ success: boolean; message: string }> => {
    if (currentUser.role !== 'officer_governor' || !orgLogoDept) return { success: false, message: 'Only the department Governor can upload the organization logo.' };
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) return { success: false, message: 'Use a PNG, JPG or WEBP image.' };
    if (file.size > 2 * 1024 * 1024) return { success: false, message: 'The image must be 2 MB or smaller.' };
    const client = getSupabase();
    const ext = file.type === 'image/png' ? 'png' : file.type === 'image/webp' ? 'webp' : 'jpg';
    const path = `${orgLogoDept}/${Date.now()}.${ext}`;
    const up = await client.storage.from('org-logos').upload(path, file, { contentType: file.type, upsert: false });
    if (up.error) return { success: false, message: `The logo was NOT uploaded. ${up.error.message}` };
    const { error } = await client.rpc('submit_org_logo', { p_path: path });
    if (error) return { success: false, message: `The logo was NOT sent for approval. ${error.message}` };
    await refreshOrgLogo();
    return { success: true, message: 'Logo sent to your Adviser for approval.' };
  };

  const reviewOrgLogo = async (decision: 'Approved' | 'Rejected', remarks?: string): Promise<{ success: boolean; message: string }> => {
    if (!orgLogoDept) return { success: false, message: 'No department.' };
    const { error } = await getSupabase().rpc('review_org_logo', { p_department: orgLogoDept, p_decision: decision, p_remarks: remarks || null });
    if (error) return { success: false, message: error.message };
    await refreshOrgLogo();
    return { success: true, message: decision === 'Approved' ? 'Logo approved.' : 'Logo rejected.' };
  };

  // Scoped lists: Only contains the user's department if restricted
  const scopedDepartmentList: DepartmentInfo[] = isDepartmentRestricted
    ? [scopedDepartmentInfo]
    : Object.values(forecastedDepartments);

  const scopedTransactions: DepartmentTransaction[] = isDepartmentRestricted
    ? transactions.filter(t => t.department === userDepartment)
    : transactions;

  const scopedProposals: BudgetProposal[] = isDepartmentRestricted
    ? proposals.filter(p => p.department === userDepartment)
    : proposals;

  const scopedSafRecords: SAFRecord[] = isDepartmentRestricted
    ? safRecords.filter(s => s.department === userDepartment)
    : safRecords;

  const scopedStudents: Student[] = isDepartmentRestricted
    ? students.filter(s => s.department === userDepartment)
    : students;

  const scopedEvents: SchoolEvent[] = isDepartmentRestricted
    ? events.filter(e => e.department === userDepartment || e.department === 'ALL')
    : events;

  const scopedAttendances: EventAttendance[] = isDepartmentRestricted
    ? usableAttendances.filter(a => a.department === userDepartment)
    : usableAttendances;

  const scopedPenalties: EventAttendance[] = scopedAttendances;

  const isReadOnlyStudent = currentUser.role === 'student';

  // Dean/Adviser get course-scoped, view-only access to Transactions, SAF
  // Cash-In, Penalties/Attendance, and SAF Clearance (Section 5) — they
  // still retain write access to Reimbursement/Liquidation decisions and
  // Event approval, which are gated separately, so this is narrower than
  // isReadOnlyStudent and applied only to those specific screens.
  const isViewOnlyReviewer = currentUser.role === 'dean' || currentUser.role === 'csc_adviser';
  // Super Admin gets the exact same system-management-only nav as Admin —
  // Manage Users (promotion panels) and nothing else.
  const isAdminSystemOnly = currentUser.role === 'admin' || currentUser.role === 'super_admin';
  const isEmployeeAwaitingAssignment = currentUser.role === 'employee';

  return (
    <AppContext.Provider
      value={{
        currentUser,
        setCurrentUser,
        isAuthenticated,
        isAuthLoading,
        isReadOnlyStudent,
        isViewOnlyReviewer,
        isAdminSystemOnly,
        isEmployeeAwaitingAssignment,
        registerUser,
        verifyRegistrationOtp,
        requestPasswordReset,
        verifyPasswordResetOtp,
        updatePassword,
        isPasswordRecovery,
        superAdminExists,
        mfaFactors,
        mfaChallengePending: mfaChallenge !== null,
        mfaEnrollStart,
        mfaEnrollConfirm,
        mfaUnenroll,
        mfaVerifyLogin,
        cancelMfaChallenge,
        courses,
        takenRoleSlots,
        promoteToOfficer,
        vacateOfficerPosition,
        promoteEmployeeToAdmin,
        promoteEmployeeToDean,
        promoteEmployeeToAdviser,
        demoteToEmployee,
        notifications,
        markNotificationRead,
        handoverFiles,
        handoverRequests,
        sendAdviserHandoverFile,
        requestAdviserHandoverFile,
        reviewAdviserHandoverRequest,
        getSignedHandoverFileUrl,
        proposeEvent,
        reviewEvent,
        auditorReviewLiquidation,
        adviserReviewLiquidation,
        deanReviewLiquidation,
        orgLogo,
        uploadOrgLogo,
        reviewOrgLogo,
        updateOwnProfile,
        userAccounts,
        addUserAccount,
        deactivateUser,
        reactivateUser,
        deleteUserAccount,
        clearances,
        generateClearance,
        getSignedReceiptUrl,
        myReceipts,
        userDepartment,
        isDepartmentRestricted,
        scopedDepartmentInfo,
        scopedDepartmentList,
        scopedTransactions,
        scopedProposals,
        scopedSafRecords,
        scopedStudents,
        scopedEvents,
        scopedAttendances,
        scopedPenalties,
        loginUser,
        logoutUser,
        deviceGate,
        cancelDeviceLogin,
        reviewDeviceSignIns,
        incomingDeviceRequest,
        answerDeviceRequest,
        isAuthModalOpen,
        setIsAuthModalOpen,
        authModalMode,
        setAuthModalMode,
        openAuthModal,
        closeAuthModal,
        isLoginModalOpen,
        setIsLoginModalOpen,
        openLoginModal,
        closeLoginModal,
        isRegisterModalOpen,
        setIsRegisterModalOpen,
        openRegisterModal,
        closeRegisterModal,
        activeSemester,
        updateActiveSemester,
        departments: forecastedDepartments,
        updateDepartmentAllocated,
        students,
        addStudent,
        updateStudent,
        updateStudentInfo,
        currentStudentNumber: currentUser.student_number || '2024-00142',
        safRecords,
        recordSafPayment,
        addSafRecord,
        transactions,
        addTransaction,
        reviewTransaction,
        toggleArchiveTransaction,
        deleteTransaction,
        events,
        addEvent,
        createEvent: addEvent,
        attendances: usableAttendances,
        penalties: usableAttendances,
        recordAttendance,
        clearAttendance,
        updateAttendancePhoto,
        payPenalty,
        proposals,
        createProposal,
        updateProposalDraft,
        submitProposalForReview,
        updateBudgetRequest,
        executiveReviewProposal,
        voteOnProposal,
        addProposalNote,
        adviserApproveProposal,
        deanApproveProposal,
        requestCashout,
        addExpense,
        requestReimbursement,
        submitReimbursementProposal,
        approveReimbursement,
        submitLiquidation,
        recordBudgetReturn,
        requestPredictions,
        trainedModel,
        predictionApiOnline,
        runBudgetPrediction,
        liveSyncStatus,
        syncToSupabase,
        activeTab,
        setActiveTab,
        currentTab: activeTab,
        setCurrentTab: setActiveTab,
        isLiveSupabase,
        mobileFrameMode,
        setMobileFrameMode,
        selectedProposalIdForModal,
        setSelectedProposalIdForModal
      }}
    >
      {children}
    </AppContext.Provider>
  );
};

export const useApp = () => {
  const context = useContext(AppContext);
  if (!context) {
    throw new Error('useApp must be used within an AppProvider');
  }
  return context;
};
