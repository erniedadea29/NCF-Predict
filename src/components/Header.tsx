import React, { useState } from 'react';
import { resolveNotificationTab, tabLabel } from '../utils/notificationRoute';
import { useApp } from '../context/AppContext';
import {
  Calendar,
  Smartphone,
  Monitor,
  ChevronDown,
  LogOut,
  Pencil,
  UserCog,
  Bell
} from 'lucide-react';
import { UserRole } from '../types';
import { SchoolYearEditModal } from './SchoolYearEditModal';
import { EditProfileModal } from './EditProfileModal';

const STAFF_ROLES: UserRole[] = ['csc_adviser', 'dean', 'admin'];

export const Header: React.FC = () => {
  const {
    currentUser,
    activeSemester,
    activeTab,
    setActiveTab,
    mobileFrameMode,
    setMobileFrameMode,
    logoutUser,
    isReadOnlyStudent,
    isViewOnlyReviewer,
    isAdminSystemOnly,
    isEmployeeAwaitingAssignment,
    notifications,
    markNotificationRead,
    reviewDeviceSignIns,
    orgLogo
  } = useApp();
  const deptLogo = currentUser.department ? `/dept-logos/${currentUser.department}.png` : null;

  const [roleMenuOpen, setRoleMenuOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [isSyModalOpen, setIsSyModalOpen] = useState(false);
  const [isEditProfileOpen, setIsEditProfileOpen] = useState(false);
  const [confirmingLogout, setConfirmingLogout] = useState(false);
  const unreadCount = notifications.filter(n => !n.read_at).length;

  const getRoleBadge = (role: UserRole) => {
    switch (role) {
      case 'officer_treasurer':
        return { label: 'Treasurer', color: 'bg-amber-100 text-amber-800 border-amber-300' };
      case 'officer_governor':
        return { label: 'Governor', color: 'bg-purple-100 text-purple-800 border-purple-300' };
      case 'council_member':
        return { label: 'Council Member', color: 'bg-blue-100 text-blue-800 border-blue-300' };
      case 'csc_adviser':
        return { label: 'Adviser', color: 'bg-emerald-100 text-emerald-800 border-emerald-300' };
      case 'dean':
        return { label: 'Dean', color: 'bg-rose-100 text-rose-800 border-rose-300' };
      case 'admin':
        return { label: 'System Admin', color: 'bg-rose-100 text-rose-800 border-rose-300' };
      case 'cashier':
        return { label: 'Cashier', color: 'bg-teal-100 text-teal-800 border-teal-300' };
      case 'student':
        return { label: 'Student', color: 'bg-slate-100 text-slate-800 border-slate-300' };
      case 'super_admin':
        return { label: 'Super Admin', color: 'bg-indigo-100 text-indigo-800 border-indigo-300' };
      case 'employee':
        return { label: 'Employee', color: 'bg-amber-100 text-amber-800 border-amber-300' };
    }
  };

  const roleInfo = getRoleBadge(currentUser.role);
  const isStaff = STAFF_ROLES.includes(currentUser.role);

  // Role-aware navigation. Students get a limited, view-only nav; Dean/
  // Adviser get a course-scoped, mostly view-only nav (Reimbursement is
  // their only write-capable finance section); Admin is system-management
  // only and never sees the council workflow at all; everyone else
  // (officers/cashier) gets the full nav.
  const fullNav = [
    { id: 'home', label: 'Home' },
    { id: 'transactions', label: 'Transactions' },
    { id: 'budget', label: 'Budget & Proposals' },
    { id: 'reimbursement', label: 'Reimbursement' },
    { id: 'liquidation_reports', label: 'Liquidation Reports' },
    { id: 'saf_students', label: 'SAF & Students' },
    { id: 'events_attendance', label: 'Events & Penalties' },
    { id: 'forecast', label: 'ML Forecast' },
    ...(isStaff ? [{ id: 'manage_users', label: 'Manage Users' }] : [])
  ];

  const studentNav = [
    { id: 'student_portal', label: 'My Student Portal' },
    { id: 'expenses', label: 'Expenses' },
    { id: 'events_attendance', label: 'Events & Penalties' }
  ];

  // Dean/Adviser: course-scoped, mostly view-only. No general "Budget and
  // Proposals" or "Draft CCS Proposal" sections — the Budget tab here
  // renders Reimbursement-only content (gated inside BudgetProposalWorkflow).
  // The archive tab differs by level (Section 3b/4): Dean's covers both
  // past Advisers and past Officers ("Historical Audit File"), Adviser's
  // covers just past Officers ("Past Officer").
  const reviewerNav = [
    { id: 'home', label: 'Home' },
    { id: 'transactions', label: 'Transactions' },
    // Section 1/3a: Adviser/Dean need an actual route to the approval
    // pipeline (Approve/Request Revision/Reject + Dean's stage tracker) —
    // previously the only "budget"-ish tab they had went straight to the
    // separate Reimbursement queue, so a submitted proposal had nowhere to
    // surface for them to act on it.
    { id: 'budget_approvals', label: 'Budget Approvals' },
    { id: 'reimbursement', label: 'Reimbursement' },
    { id: 'liquidation_reports', label: 'Liquidation Reports' },
    { id: 'saf_students', label: 'SAF' },
    { id: 'events_attendance', label: 'Events & Penalties' },
    currentUser.role === 'dean'
      ? { id: 'past_adviser', label: 'Historical Audit File' }
      : { id: 'past_officer', label: 'Past Officer' },
    { id: 'manage_users', label: 'Manage Users' }
  ];

  // Admin/Super Admin: system-management only — no council workflow, no finance tabs.
  const adminNav = [
    { id: 'manage_users', label: 'Manage Users' }
  ];

  // Employee: no tabs at all — App.tsx renders an "Awaiting Assignment"
  // placeholder regardless of currentTab until they're promoted.
  const employeeNav: { id: string; label: string }[] = [];

  const navList = isReadOnlyStudent
    ? studentNav
    : isEmployeeAwaitingAssignment
      ? employeeNav
      : isAdminSystemOnly
        ? adminNav
        : isViewOnlyReviewer
          ? reviewerNav
          : fullNav;

  return (
    <header className="bg-[#0B3D2E] border-b-4 border-[#F2B705] sticky top-0 z-40 shadow-xs no-print">
      {/* Top Utility Bar */}
      <div className="max-w-7xl mx-auto px-3 sm:px-6 py-2 flex items-center justify-between border-b border-white/10 text-xs text-[#DCE9E1]">
        <div className="flex items-center gap-2 sm:gap-3">
          {/* Brand Logo */}
          <div className="flex items-center gap-2">
            <div className="flex items-center gap-1 shrink-0">
              <img src="/ncf-logo.png" alt="Naga College Foundation logo" className="w-9 h-9 object-contain shrink-0" />
              {/* Department seal, then the organization logo once the Adviser approved it */}
              {deptLogo && (
                <img src={deptLogo} alt={`${currentUser.department} logo`} title={currentUser.department}
                  className="w-9 h-9 object-contain shrink-0"
                  onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = 'none'; }} />
              )}
              {orgLogo?.approvedUrl && (
                <img src={orgLogo.approvedUrl} alt="Organization logo" title="Organization logo"
                  className="w-9 h-9 rounded-full object-cover shrink-0"
                  onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = 'none'; }} />
              )}
            </div>
            <div>
              <div className="font-extrabold text-white text-sm leading-tight flex items-center gap-1.5">
                NCF PREDICT
              </div>
              <p className="text-[11px] text-[#B9D3C4] hidden sm:block">Budget & Student Activity Fund (SAF) System</p>
            </div>
          </div>
        </div>

        {/* Action Pills */}
        <div className="flex items-center gap-2 sm:gap-3">
          {/* Academic Year Pill — editing is Admin/Super Admin only (Sections
              2 & 4: Adviser/Dean are explicitly restricted from changing the
              school year); everyone else, including students, is read-only. */}
          <button
            onClick={() => isAdminSystemOnly && setIsSyModalOpen(true)}
            className={`flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#F2B705] text-[#0B3D2E] font-bold text-xs shadow-xs transition ${
              isAdminSystemOnly ? 'hover:bg-[#D9A404] cursor-pointer' : 'cursor-default opacity-90'
            }`}
            title={isAdminSystemOnly ? 'Click to edit Semester & School Year' : 'Current academic period — only Admin/Super Admin can change this'}
          >
            <Calendar className="w-3 h-3 opacity-80" />
            <span>{activeSemester.school_year_label}</span>
            {isAdminSystemOnly && <Pencil className="w-3 h-3 opacity-70" />}
          </button>

          {/* Mobile Shell Simulation Toggle */}
          <button
            onClick={() => setMobileFrameMode(!mobileFrameMode)}
            className="hidden sm:flex items-center gap-1 px-2.5 py-1 rounded-full bg-white/10 border border-white/20 hover:bg-white/20 text-white transition text-xs font-medium cursor-pointer"
            title="Toggle Mobile Simulator View"
          >
            {mobileFrameMode ? <Monitor className="w-3.5 h-3.5 text-white" /> : <Smartphone className="w-3.5 h-3.5 text-white" />}
            <span>{mobileFrameMode ? 'Full View' : 'Mobile Frame'}</span>
          </button>

          {/* Notification Bell — event publish/approval and SAF receipt alerts */}
          <div className="relative">
            <button
              onClick={() => { setNotifOpen(!notifOpen); setRoleMenuOpen(false); }}
              className="relative p-1.5 sm:p-2 rounded-full bg-white/10 border border-white/20 hover:bg-white/20 transition cursor-pointer"
              title="Notifications"
            >
              <Bell className="w-4 h-4 text-white" />
              {unreadCount > 0 && (
                <span className="absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-full bg-rose-600 text-white text-[9px] font-black flex items-center justify-center">
                  {unreadCount > 9 ? '9+' : unreadCount}
                </span>
              )}
            </button>

            {notifOpen && (
              <div className="absolute right-0 mt-2 w-72 bg-white rounded-xl shadow-xl border border-slate-200 py-2 z-50 animate-in fade-in zoom-in-95 max-h-96 overflow-y-auto">
                <div className="px-3 py-1.5 border-b border-slate-100 flex items-center justify-between">
                  <p className="text-xs font-bold text-slate-700">Notifications</p>
                  {unreadCount > 0 && (
                    <div className="flex items-center gap-2">
                      <span className="text-[10px] text-red-600 font-bold">{unreadCount} unread</span>
                      <button
                        onClick={() => notifications.filter(n => !n.read_at).forEach(n => markNotificationRead(n.id))}
                        className="text-[10px] font-bold text-[#0B3D2E] hover:underline cursor-pointer"
                      >
                        Mark all read
                      </button>
                    </div>
                  )}
                </div>
                {notifications.length === 0 ? (
                  <p className="px-3 py-6 text-center text-xs text-slate-400">No notifications yet.</p>
                ) : (
                  <div className="py-1">
                    {notifications.map(n => {
                      // Clicking opens the page the notification is about (and marks it read).
                      // Sign-in notifications open the "Is this you?" review instead of a page.
                      const isSignIn = /^(Sign-in attempt on|New sign-in on|Blocked sign-in on)/.test(n.title);
                      const target = isSignIn ? null : resolveNotificationTab(n, currentUser.role, navList.map(item => item.id));
                      return (
                        <button
                          key={n.id}
                          onClick={() => {
                            if (!n.read_at) markNotificationRead(n.id);
                            if (isSignIn) reviewDeviceSignIns();
                            else if (target) setActiveTab(target);
                            setNotifOpen(false);
                          }}
                          className={`relative w-full text-left pl-3 pr-7 py-2.5 text-xs transition cursor-pointer border-l-4 border-b border-b-slate-100 ${
                            n.read_at
                              ? 'border-l-transparent bg-white hover:bg-[#FBFAF4]'
                              : 'border-l-[#F2B705] bg-[#FFF8E1] hover:bg-[#FDEFC2]'
                          }`}
                        >
                          {/* Unread dot, upper right */}
                          {!n.read_at && (
                            <span className="absolute top-3 right-2.5 w-2.5 h-2.5 rounded-full bg-red-600 ring-2 ring-white" aria-label="Unread" />
                          )}
                          <p className={n.read_at ? 'font-medium text-slate-600' : 'font-extrabold text-[#0B3D2E]'}>{n.title}</p>
                          {n.body && <p className={`mt-0.5 ${n.read_at ? 'text-slate-400' : 'text-slate-700'}`}>{n.body}</p>}
                          <p className="text-[10px] text-slate-400 mt-1 flex items-center justify-between gap-2">
                            <span>{new Date(n.created_at).toLocaleString()}</span>
                            {isSignIn
                              ? <span className="font-bold text-rose-600 shrink-0">Review sign-in →</span>
                              : target && <span className="font-bold text-[#0B3D2E] shrink-0">Open {tabLabel(target, navList)} →</span>}
                          </p>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* User Menu */}
          <div className="relative">
            <button
              onClick={() => { setRoleMenuOpen(!roleMenuOpen); setNotifOpen(false); }}
              className="flex items-center gap-1.5 p-1 sm:px-2.5 sm:py-1 rounded-full bg-white/10 border border-white/20 hover:bg-white/20 transition cursor-pointer"
            >
              <div className="w-6 h-6 rounded-full bg-[#F2B705] text-[#0B3D2E] font-bold flex items-center justify-center text-xs">
                {currentUser.name.charAt(0)}
              </div>
              <span className="hidden lg:inline text-xs font-semibold text-white truncate max-w-[110px]">
                {currentUser.name.split(' ')[0]}
              </span>
              <ChevronDown className="w-3.5 h-3.5 text-[#DCE9E1]" />
            </button>

            {roleMenuOpen && (
              <div className="absolute right-0 mt-2 w-64 bg-white rounded-xl shadow-xl border border-slate-200 py-2 z-50 animate-in fade-in zoom-in-95">
                <div className="px-3 py-2 border-b border-slate-100">
                  <p className="text-xs text-slate-500">Logged in as:</p>
                  <p className="font-bold text-slate-900 text-sm truncate">{currentUser.name}</p>
                  <span className={`inline-block text-[11px] font-semibold px-2 py-0.5 mt-1 rounded border ${roleInfo?.color}`}>
                    {currentUser.officer_position || roleInfo?.label}
                  </span>
                  {currentUser.department && (
                    <p className="text-[10px] text-slate-400 mt-1">Dept: {currentUser.department}</p>
                  )}
                </div>

                <div className="p-1">
                  <button
                    onClick={() => { setIsEditProfileOpen(true); setRoleMenuOpen(false); }}
                    className="w-full text-left px-3 py-1.5 text-xs rounded-lg hover:bg-[#EEF4F0] text-[#0B3D2E] font-semibold flex items-center gap-2 transition cursor-pointer"
                  >
                    <UserCog className="w-3.5 h-3.5 text-slate-500" />
                    <span>Edit Profile</span>
                  </button>
                  <button
                    onClick={() => { setRoleMenuOpen(false); setConfirmingLogout(true); }}
                    className="w-full text-left px-3 py-1.5 text-xs rounded-lg hover:bg-red-100 text-red-700 font-semibold flex items-center gap-2 transition cursor-pointer"
                  >
                    <LogOut className="w-3.5 h-3.5 text-rose-600" />
                    <span>Log Out</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {confirmingLogout && (
        <div className="fixed inset-0 z-[60] bg-[#0B3D2E]/40 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl border-t-4 border-t-[#F2B705] border border-slate-200 w-full max-w-xs p-5 space-y-4">
            <div>
              <h3 className="font-extrabold text-slate-900 text-base">Log out?</h3>
              <p className="text-xs text-slate-500 mt-1">You'll need to log in again to access your account.</p>
            </div>
            <div className="flex gap-2">
              <button
                onClick={() => setConfirmingLogout(false)}
                className="flex-1 py-2 rounded-xl text-xs font-bold bg-white border border-[#0B3D2E]/20 hover:bg-[#EEF4F0] text-[#0B3D2E] transition cursor-pointer"
              >
                Cancel
              </button>
              <button
                onClick={() => { logoutUser(); setConfirmingLogout(false); }}
                className="flex-1 py-2 rounded-xl text-xs font-bold bg-red-600 hover:bg-red-700 text-white transition cursor-pointer"
              >
                Log Out
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main Horizontal Tab Navigation (role-aware) */}
      <div className="max-w-7xl mx-auto px-3 sm:px-6">
        <nav className="flex space-x-1 sm:space-x-6 overflow-x-auto scrollbar-none py-2 text-sm font-semibold">
          {navList.map((item) => (
            <button
              key={item.id}
              onClick={() => setActiveTab(item.id)}
              className={`pb-2 px-3 border-b-2 transition whitespace-nowrap cursor-pointer ${
                activeTab === item.id
                  ? 'border-[#F2B705] text-white'
                  : 'border-transparent text-[#DCE9E1] hover:text-white hover:border-white/40'
              }`}
            >
              {item.label}
            </button>
          ))}
        </nav>
      </div>

      <SchoolYearEditModal isOpen={isSyModalOpen} onClose={() => setIsSyModalOpen(false)} />
      <EditProfileModal isOpen={isEditProfileOpen} onClose={() => setIsEditProfileOpen(false)} />
    </header>
  );
};
