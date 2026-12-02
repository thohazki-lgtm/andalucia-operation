import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type ReactNode, type PointerEvent as ReactPointerEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { bookingApi, chargeableApi, guestOccasionApi, maintenanceApi, operationsApi, reportingApi, staffAccessApi, staffApi, trainingApi } from './api'
import { LEAVE_CLASSIFICATION_LABELS, canManageDutyCodeAvailability, config, coreDutyCode, isLeaveClassification, type AttendanceRecord, type BookingRecord, type ConfigOption, type EmployeeAccessSnapshot, type EmployeeLeaveView, type MaintenanceRecord, type OperationalReport, type RosterBatchChange, type RosterEntry, type RosterMonthState, type Staff, type TrainingCustomization, type TrainingSession } from './domain'
import { StaffTrainingHistoryPanel, TrainingConfigurationManager } from './training'
import { TrainingR2Page as TrainingPage } from './training-r2'
import { BookingConfigurationManager, BookingsPage } from './bookings'
import { ChargeableConfigurationManager } from './chargeables'
import { IncentivesBillTipsPage } from './financial-preview'
import { GuestOccasionConfigurationManager, GuestOccasionsPage } from './guest-occasions'
import { MaintenanceConfigurationManager, MaintenancePage } from './maintenance'
import { ReportsPage } from './reports'
import { EntitlementPoliciesPanel, LeaveTypesPanel, PublicHolidaySettingsManager, StaffEntitlementsManager } from './workforce'
import { addCalendarDays, addCalendarMonths, calendarDates, monthRange, rosterWeekRange, serviceDate, serviceTime, weekRange } from './service-date'
import { requestWorkflow } from './workflow-intent'
import { StaffLeaveAvailability } from './staff-leave'
import { LeavePlannerPanel } from './leave-planner'
import { buildDailyTraining, buildDashboardData, buildHostessServiceBoard, buildTeamToday, dashboardOccasionStyle } from './dashboard-data'
import { StaffMembershipBaselinePanel } from './staff-membership-baseline'
import { AuthUserButton, useAuth } from './auth'
import { DatabaseHealthPanel } from './database-health'
import { moveDutyCode, type DutyCodeDropPlacement } from './duty-code-order'
import { StaffAccountManagement } from './staff-account-management'
import { MyTimesheetPage } from './my-timesheet'
import { ManagerTimesheets } from './manager-timesheets'
import { designationLabel, staffDirectorySearchText } from './staff-directory-view'
import { shareOrDownloadRosterPdf } from './roster-pdf'
import { approvedDutyFinancialRule } from './duty-financial-policy'
import { ActionButton, DateControl, IconAction, StatusPill, SvgIcon } from './action-system'
import { BrandWordmark } from './brand'
import { StaffHeaderMonthNavigation } from './staff-header-month-navigation'
import { accessibleApplicationPages, canAccessCustomizationCategory, hasPermission } from './module-access'
import { EmployeeSafeModule } from './staff-access'

const navigation = [
 { label: 'Dashboard', icon: '⌂', eyebrow: 'OPERATIONS OVERVIEW' },
 { label: 'Staff Management', icon: '♙', eyebrow: 'TEAM DIRECTORY' },
 { label: 'Duty Roster', icon: '▦', eyebrow: 'WORKFORCE PLANNING' },
 { label: 'Leave Planner', icon: '◇', eyebrow: 'LEAVE & ENTITLEMENTS' },
 { label: 'Training', icon: '✦', eyebrow: 'PEOPLE DEVELOPMENT' },
 { label: 'Bookings', icon: '▤', eyebrow: 'RESTAURANT RESERVATIONS' },
 { label: 'Guest Occasions', icon: '♡', eyebrow: 'GUEST EXPERIENCE' },
 { label: 'Incentives & Bill Tips', icon: '$', eyebrow: 'SERVICE REVENUE' },
 { label: 'Maintenance', icon: '⚒', eyebrow: 'OPERATIONS SUPPORT' },
 { label: 'Reports', icon: '▥', eyebrow: 'MANAGEMENT REPORTING' },
 { label: 'Customization Center', icon: '⚙', eyebrow: 'SYSTEM CONFIGURATION' }
] as const
const employeeNavigation = [{ label: 'My Timesheet', icon: '◷', eyebrow: 'EMPLOYEE SELF SERVICE' }] as const
const moduleThemeClass = (page: string) => `module-${page.toLowerCase().replaceAll('&', 'and').replaceAll(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`
const dutyDisplayCode = (option?: ConfigOption) => option?.metadata?.displayCode?.trim() || option?.value || ''
const isLegacySickLeave = (option?: ConfigOption) => dutyDisplayCode(option).toUpperCase() === 'SK'
const dutyFinancialRuleView = (option: ConfigOption) => {
 const approvedRule = approvedDutyFinancialRule(option); const storedEligible = option.metadata?.billTipEligible; const units = approvedRule?.workedDayUnits ?? option.metadata?.billTipWorkedDayUnits; const eligible = approvedRule?.billTipEligible ?? (storedEligible === false || storedEligible === true && (units === 0 || units === 1) ? storedEligible : undefined)
 return { eligible, units, label: typeof eligible !== 'boolean' ? 'Decision required' : eligible === false ? 'Not eligible · 0 days' : `Eligible · ${units} day${units === 1 ? '' : 's'}` }
}
const readableDutyText = (color?: string) => { const match = /^#([0-9a-f]{6})$/i.exec(color || ''); if (!match) return '#ffffff'; const value = Number.parseInt(match[1], 16); const red = value >> 16; const green = value >> 8 & 255; const blue = value & 255; return (red * 299 + green * 587 + blue * 114) / 1000 >= 150 ? '#173247' : '#ffffff' }
function DutyCodeSelect({ value, options, label, title, disabled, mobile = false, onChange }: { value: string; options: ConfigOption[]; label: string; title: string; disabled?: boolean; mobile?: boolean; onChange: (value: string) => void }) {
 const [open, setOpen] = useState(false); const [menuPosition, setMenuPosition] = useState({ top: 0, left: 0, width: 220, maxHeight: 240 }); const buttonRef = useRef<HTMLButtonElement>(null); const menuRef = useRef<HTMLDivElement>(null); const selected = options.find(item => item.value === value)
 const positionMenu = useCallback(() => { const rect = buttonRef.current?.getBoundingClientRect(); if (!rect) return; const width = Math.min(Math.max(rect.width, mobile ? 260 : 220), window.innerWidth - 24); const maxHeight = Math.min(260, window.innerHeight - 24); const openAbove = window.innerHeight - rect.bottom < maxHeight && rect.top > maxHeight; setMenuPosition({ top: openAbove ? Math.max(12, rect.top - maxHeight - 6) : Math.min(rect.bottom + 6, window.innerHeight - maxHeight - 12), left: Math.min(Math.max(12, rect.left), window.innerWidth - width - 12), width, maxHeight }) }, [mobile])
 useLayoutEffect(() => { if (!open) return; positionMenu(); const closeOutside = (event: PointerEvent) => { const target = event.target as Node; if (!buttonRef.current?.contains(target) && !menuRef.current?.contains(target)) setOpen(false) }; const closeEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') { setOpen(false); buttonRef.current?.focus() } }; const reposition = () => positionMenu(); document.addEventListener('pointerdown', closeOutside); document.addEventListener('keydown', closeEscape); window.addEventListener('resize', reposition); window.addEventListener('scroll', reposition, true); const focusTimer = window.setTimeout(() => { const selectedOption = menuRef.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]'); (selectedOption || menuRef.current?.querySelector<HTMLButtonElement>('[role="option"]'))?.focus() }, 0); return () => { window.clearTimeout(focusTimer); document.removeEventListener('pointerdown', closeOutside); document.removeEventListener('keydown', closeEscape); window.removeEventListener('resize', reposition); window.removeEventListener('scroll', reposition, true) } }, [open, positionMenu])
 const moveFocus = (event: ReactKeyboardEvent<HTMLDivElement>) => { if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return; event.preventDefault(); const items = [...(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="option"]') || [])]; if (!items.length) return; const current = items.indexOf(document.activeElement as HTMLButtonElement); const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : event.key === 'ArrowDown' ? (current + 1) % items.length : (current - 1 + items.length) % items.length; items[next]?.focus() }
 return <div className={`duty-code-select${mobile ? ' mobile-duty-select' : ''}`}>
  <button
   ref={buttonRef}
   type="button"
   className={`duty-code-trigger${selected ? '' : ' no-assignment'}`}
   aria-label={label}
   aria-haspopup="listbox"
   aria-expanded={open}
   title={title}
   disabled={disabled}
   style={selected ? { backgroundColor: selected.color, color: readableDutyText(selected.color) } : undefined}
   onClick={() => setOpen(current => !current)}
   onKeyDown={event => { if (event.key === 'ArrowDown') { event.preventDefault(); setOpen(true) } }}
  >
   <span className="duty-code-trigger-copy"><b>{selected ? dutyDisplayCode(selected) : 'Select duty'}</b>{mobile && selected && <small>{selected.label}</small>}</span>
   <SvgIcon name="chevron-right" className="duty-code-chevron" />
  </button>
  {open && createPortal(<div ref={menuRef} className="duty-code-menu" role="listbox" aria-label={`${label} options`} style={{ top: menuPosition.top, left: menuPosition.left, width: menuPosition.width, maxHeight: menuPosition.maxHeight }} onKeyDown={moveFocus}>{options.map(item => <button type="button" role="option" aria-selected={item.value === value} key={item.id} onClick={() => { onChange(item.value); setOpen(false); buttonRef.current?.focus() }}><span className="duty-code-option-pill" style={{ backgroundColor: item.color, color: readableDutyText(item.color) }}>{dutyDisplayCode(item)}</span><span className="duty-code-option-copy"><b>{item.label}</b>{!item.active && <small>Historical</small>}</span></button>)}</div>, document.body)}
 </div>
}
function DutyCodeReadOnly({ value, options, label, title, mobile = false }: { value: string; options: ConfigOption[]; label: string; title: string; mobile?: boolean }) {
 const selected = options.find(item => item.value === value)
 return <div className={`duty-code-select duty-code-readonly${mobile ? ' mobile-duty-select' : ''}`}>
  <div className={`duty-code-trigger${selected ? '' : ' no-assignment'}`} role="img" aria-label={label} title={title} style={selected ? { backgroundColor: selected.color, color: readableDutyText(selected.color) } : undefined}>
   <span className="duty-code-trigger-copy"><b>{selected ? dutyDisplayCode(selected) : 'Unassigned'}</b>{mobile && selected && <small>{selected.label}</small>}</span>
  </div>
 </div>
}
type StaffDirectorySelectOption = { value: string; label: string }
function StaffDirectorySelect({ value, options, label, onChange }: { value: string; options: StaffDirectorySelectOption[]; label: string; onChange: (value: string) => void }) {
 const [open, setOpen] = useState(false); const [menuPosition, setMenuPosition] = useState({ top: 0, left: 0, width: 220, maxHeight: 260 }); const buttonRef = useRef<HTMLButtonElement>(null); const menuRef = useRef<HTMLDivElement>(null); const selected = options.find(option => option.value === value) || options[0]
 const positionMenu = useCallback(() => { const rect = buttonRef.current?.getBoundingClientRect(); if (!rect) return; const width = Math.min(Math.max(rect.width, 220), window.innerWidth - 24); const maxHeight = Math.min(300, window.innerHeight - 24); const openAbove = window.innerHeight - rect.bottom < maxHeight && rect.top > maxHeight; setMenuPosition({ top: openAbove ? Math.max(12, rect.top - maxHeight - 6) : Math.min(rect.bottom + 6, window.innerHeight - maxHeight - 12), left: Math.min(Math.max(12, rect.left), window.innerWidth - width - 12), width, maxHeight }) }, [])
 useLayoutEffect(() => { if (!open) return; positionMenu(); const closeOutside = (event: PointerEvent) => { const target = event.target as Node; if (!buttonRef.current?.contains(target) && !menuRef.current?.contains(target)) setOpen(false) }; const closeEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') { setOpen(false); buttonRef.current?.focus() } }; const reposition = () => positionMenu(); document.addEventListener('pointerdown', closeOutside); document.addEventListener('keydown', closeEscape); window.addEventListener('resize', reposition); window.addEventListener('scroll', reposition, true); const focusTimer = window.setTimeout(() => { const selectedOption = menuRef.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]'); (selectedOption || menuRef.current?.querySelector<HTMLButtonElement>('[role="option"]'))?.focus() }, 0); return () => { window.clearTimeout(focusTimer); document.removeEventListener('pointerdown', closeOutside); document.removeEventListener('keydown', closeEscape); window.removeEventListener('resize', reposition); window.removeEventListener('scroll', reposition, true) } }, [open, positionMenu])
 const moveFocus = (event: ReactKeyboardEvent<HTMLDivElement>) => { if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return; event.preventDefault(); const items = [...(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="option"]') || [])]; if (!items.length) return; const current = items.indexOf(document.activeElement as HTMLButtonElement); const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : event.key === 'ArrowDown' ? (current + 1) % items.length : (current - 1 + items.length) % items.length; items[next]?.focus() }
 return <div className="staff-filter-select">
  <button ref={buttonRef} type="button" className="staff-filter-select-trigger" aria-label={label} aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen(current => !current)} onKeyDown={event => { if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setOpen(true) } }}><span>{selected?.label || 'Select'}</span><SvgIcon name="chevron-right" /></button>
  {open && createPortal(<div ref={menuRef} className="staff-filter-menu" role="listbox" aria-label={`${label} options`} style={{ top: menuPosition.top, left: menuPosition.left, width: menuPosition.width, maxHeight: menuPosition.maxHeight }} onKeyDown={moveFocus}>{options.map(option => <button type="button" role="option" aria-selected={option.value === value} key={option.value} onClick={() => { onChange(option.value); setOpen(false); buttonRef.current?.focus() }}><span className="staff-filter-option-check" aria-hidden="true">{option.value === value ? '✓' : ''}</span><span>{option.label}</span></button>)}</div>, document.body)}
 </div>
}
function App() {
 const { user } = useAuth()
 const accessiblePages = useMemo(() => accessibleApplicationPages(user), [user.permissionKeys])
 const accessiblePageSet = useMemo(() => new Set<string>(accessiblePages), [accessiblePages])
 const visibleNavigation = useMemo(() => [...navigation, ...employeeNavigation].filter(item => accessiblePageSet.has(item.label)), [accessiblePageSet])
 const initialPage = visibleNavigation[0]?.label || 'My Timesheet'
 const employeeSafeAccess = hasPermission(user, 'view_staff_dashboard') && !hasPermission(user, 'manage_staff')
 const canLoadStaff = hasPermission(user, 'manage_staff') || hasPermission(user, 'view_staff_directory')
 const [reportBooking, setReportBooking] = useState<{ id: string; date: string } | null>(null)
 const [trainingCustomization, setTrainingCustomization] = useState<TrainingCustomization>({ defaults: { durationMinutes: 30, trainerMode: 'venue_manager', trainerStaffId: null, location: 'Andalucía', categoryValue: null, participantSelection: 'eligible_staff' }, target: { id: '', versionNumber: 1, effectiveMonth: '2026-09-01', monthlyTargetMinutes: 3600, monthlyTargetHours: 60, perHeadTargetMinutes: 216, perHeadTargetHours: 3.6, participantCreditCapMinutes: 30, calculationPolicyVersion: 'training-credit-v1', approvedBy: '', approvedAt: '' }, workflow: [{ state: 'scheduled', label: 'Scheduled', color: '#2f8063', protected: true }, { state: 'awaiting_confirmation', label: 'Awaiting Confirmation', color: '#b38b3a', protected: true }, { state: 'completed', label: 'Completed', color: '#1b6288', protected: true }, { state: 'cancelled', label: 'Cancelled', color: '#a7b0ba', protected: true }] })
 const [page, setPage] = useState<string>(initialPage); const [configuration, setConfiguration] = useState(config); const [staff, setStaff] = useState<Staff[]>([]); const [staffLoading, setStaffLoading] = useState(canLoadStaff); const [staffError, setStaffError] = useState(''); const [toast, setToast] = useState(''); const [showStaff, setShowStaff] = useState(false); const [mobileNavigationOpen, setMobileNavigationOpen] = useState(false); const [reportHeaderDate, setReportHeaderDate] = useState(formatDate(serviceDate())); const [rosterUnsaved, setRosterUnsaved] = useState(false); const [reportsUnsaved, setReportsUnsaved] = useState(false); const [maintenanceTargetId, setMaintenanceTargetId] = useState<string | null>(null); const [staffPageContext, setStaffPageContext] = useState('TEAM DIRECTORY'); const [leavePlannerTarget, setLeavePlannerTarget] = useState<{ view: 'planner' | 'history'; staffId?: string } | null>(null)
 useEffect(() => { if (!accessiblePageSet.has(page)) setPage(initialPage) }, [accessiblePageSet, initialPage, page])
 const loadStaff = async () => { if (!canLoadStaff) return; setStaffLoading(true); setStaffError(''); try { if (employeeSafeAccess) { const snapshot = await staffAccessApi.snapshot(serviceDate()); setStaff(snapshot.directory); setConfiguration(current => ({ ...current, dutyCodes: snapshot.dashboard.dutyOptions, employmentStatuses: snapshot.dashboard.employmentStatuses, positions: snapshot.dashboard.positions })) } else setStaff(await staffApi.list()) } catch (error) { setStaffError(error instanceof Error ? error.message : 'Unable to load staff records.') } finally { setStaffLoading(false) } }
 useEffect(() => { if (!canLoadStaff) { setStaffLoading(false); return }; void loadStaff() }, [canLoadStaff])
 useEffect(() => { if (!hasPermission(user, 'manage_duty_roster') && !hasPermission(user, 'manage_staff')) return; void operationsApi.attendanceStatuses().then(statuses => setConfiguration(current => ({ ...current, attendanceStatuses: statuses }))).catch(() => setToast('Unable to load attendance statuses.')); void staffApi.configuration().then(staffConfiguration => setConfiguration(current => ({ ...current, ...staffConfiguration }))).catch(() => setToast('Unable to load staff configuration.')) }, [user.permissionKeys])
 const applyTrainingConfiguration = (training: Awaited<ReturnType<typeof trainingApi.configuration>>) => { setConfiguration(current => ({ ...current, trainingCategories: training.categories, trainingStatuses: training.statuses, trainingAttendanceStatuses: training.attendanceStatuses })); setTrainingCustomization(current => ({ defaults: training.defaults || current.defaults, target: training.target || current.target, workflow: training.workflow || current.workflow })) }
 useEffect(() => { if (!hasPermission(user, 'manage_training')) return; void trainingApi.configuration().then(applyTrainingConfiguration).catch(() => setToast('Unable to load training configuration.')) }, [user.permissionKeys])
 useEffect(() => { if (!hasPermission(user, 'manage_bookings')) return; void bookingApi.configuration().then(booking => setConfiguration(current => ({ ...current, bookingStatuses: booking.statuses, bookingSources: booking.sources, restaurantTables: booking.tables, restaurantTableRanges: booking.tableRanges, bookingWalkInFields: booking.walkInFields }))).catch(() => setToast('Unable to load booking configuration.')) }, [user.permissionKeys])
 useEffect(() => { if (!hasPermission(user, 'manage_chargeables')) return; void chargeableApi.configuration().then(chargeable => setConfiguration(current => ({ ...current, chargeableItems: chargeable.items, chargeableStatuses: chargeable.statuses, wineSpiritCatalog: chargeable.wineCatalog ?? [] }))).catch(() => setToast('Unable to load chargeable configuration.')) }, [user.permissionKeys])
 useEffect(() => { if (!hasPermission(user, 'manage_guest_occasions')) return; void guestOccasionApi.configuration().then(occasion => setConfiguration(current => ({ ...current, occasionTypes: occasion.types, occasionStatuses: occasion.statuses }))).catch(() => setToast('Unable to load guest occasion configuration.')) }, [user.permissionKeys])
 useEffect(() => { if (!hasPermission(user, 'manage_maintenance')) return; void maintenanceApi.configuration().then(maintenance => setConfiguration(current => ({ ...current, maintenanceAreas: maintenance.areas, maintenanceStatuses: maintenance.statuses }))).catch(() => setToast('Unable to load maintenance configuration.')) }, [user.permissionKeys])
 useEffect(() => { if (!mobileNavigationOpen) return; const closeOnEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') setMobileNavigationOpen(false) }; document.addEventListener('keydown', closeOnEscape); return () => document.removeEventListener('keydown', closeOnEscape) }, [mobileNavigationOpen])
 const dutyOptions = configuration.dutyCodes
 const saveStaffConfiguration = async (group: 'duty-codes' | 'employment-statuses' | 'positions', option: ConfigOption) => { const prepared = group === 'duty-codes' && !option.value ? { ...option, value: `DUTY_${crypto.randomUUID().replaceAll('-', '').toUpperCase()}` } : option; const saved = await staffApi.saveConfiguration(group, prepared); const configGroup = group === 'duty-codes' ? 'dutyCodes' : group === 'employment-statuses' ? 'employmentStatuses' : 'positions'; setConfiguration(current => ({ ...current, [configGroup]: current[configGroup].some(item => item.id === saved.id) ? current[configGroup].map(item => item.id === saved.id ? saved : item) : [...current[configGroup], saved] })); if (group !== 'duty-codes') setToast('Staff configuration saved.') }
 const activateDutyCode = async (code: string) => { await staffApi.activateDutyCode(code); const refreshed = await staffApi.configuration(); const persisted = refreshed.dutyCodes.find(item => String(item.metadata?.displayCode || item.value).trim().toUpperCase() === code.trim().toUpperCase() && item.active); if (!persisted) throw new Error(`${code.toUpperCase()} activation was not confirmed by the saved Duty Code configuration.`); setConfiguration(current => ({ ...current, dutyCodes: refreshed.dutyCodes })); setToast(`${persisted.metadata?.displayCode || persisted.value} · ${persisted.label} activated for Duty Roster.`) }
 const reorderDutyCodes = async (orderedIds: string[]) => { const previous = configuration.dutyCodes; const activeById = new Map(previous.filter(item => item.active).map(item => [item.id, item])); if (orderedIds.length !== activeById.size || new Set(orderedIds).size !== orderedIds.length || orderedIds.some(id => !activeById.has(id))) throw new Error('Duty Code order no longer matches the active configuration. Refresh and try again.'); const optimistic = [...orderedIds.map(id => activeById.get(id)!), ...previous.filter(item => !item.active)]; setConfiguration(current => ({ ...current, dutyCodes: optimistic })); try { const dutyCodes = await staffApi.reorderDutyCodes(orderedIds); setConfiguration(current => ({ ...current, dutyCodes })) } catch (error) { setConfiguration(current => ({ ...current, dutyCodes: previous })); throw error } }
 const removeDutyCode = async (id: string) => { const result = await staffApi.removeDutyCode(id); setConfiguration(current => ({ ...current, dutyCodes: result.mode === 'deleted' ? current.dutyCodes.filter(item => item.id !== id) : current.dutyCodes.map(item => item.id === id && result.option ? result.option : item) })) }
 const saveBookingConfiguration = async (group: 'statuses' | 'sources' | 'tables' | 'tableRanges' | 'walkInFields', option: ConfigOption) => { const saved = await bookingApi.saveConfiguration(group, option); if (group === 'tableRanges') { const booking = await bookingApi.configuration(); setConfiguration(current => ({ ...current, restaurantTables: booking.tables, restaurantTableRanges: booking.tableRanges })); return } const configGroup = group === 'statuses' ? 'bookingStatuses' : group === 'sources' ? 'bookingSources' : group === 'tables' ? 'restaurantTables' : 'bookingWalkInFields'; setConfiguration(current => ({ ...current, [configGroup]: current[configGroup].some(item => item.id === saved.id) ? current[configGroup].map(item => item.id === saved.id ? saved : item) : [...current[configGroup], saved] })) }
 const resetWalkInConfiguration = async () => { const fields = await bookingApi.resetWalkInFields(); setConfiguration(current => ({ ...current, bookingWalkInFields: fields })) }
 const saveChargeableConfiguration = async (group: 'items' | 'statuses' | 'wine-catalog', option: ConfigOption) => { const saved = await chargeableApi.saveConfiguration(group, option); const configGroup = group === 'items' ? 'chargeableItems' : group === 'statuses' ? 'chargeableStatuses' : 'wineSpiritCatalog'; setConfiguration(current => ({ ...current, [configGroup]: current[configGroup].some(item => item.id === saved.id) ? current[configGroup].map(item => item.id === saved.id ? saved : item) : [...current[configGroup], saved] })); setToast('Chargeable configuration saved.') }
 const saveGuestOccasionConfiguration = async (group: 'types' | 'statuses', option: ConfigOption) => { const saved = await guestOccasionApi.saveConfiguration(group, option); const configGroup = group === 'types' ? 'occasionTypes' : 'occasionStatuses'; setConfiguration(current => ({ ...current, [configGroup]: current[configGroup].some(item => item.id === saved.id) ? current[configGroup].map(item => item.id === saved.id ? saved : item) : [...current[configGroup], saved] })); setToast('Guest occasion configuration saved.') }
 const saveMaintenanceConfiguration = async (group: 'areas' | 'statuses', option: ConfigOption) => { const saved = await maintenanceApi.saveConfiguration(group, option); const configGroup = group === 'areas' ? 'maintenanceAreas' : 'maintenanceStatuses'; setConfiguration(current => ({ ...current, [configGroup]: current[configGroup].some(item => item.id === saved.id) ? current[configGroup].map(item => item.id === saved.id ? saved : item) : [...current[configGroup], saved] })); setToast('Maintenance configuration saved.') }
 const updateStaff = async (record: Staff) => { const existing = staff.some(item => item.id === record.id); const saved = existing ? await staffApi.update(record) : await staffApi.create(record); setStaff(current => current.some(item => item.id === saved.id) ? current.map(item => item.id === saved.id ? saved : item) : [...current, saved]); setToast(`${saved.name} saved. Changes persist in the staff data store.`) }
 const reorderStaff = async (orderedIds: string[]) => { const previous = staff; const byId = new Map(previous.map(person => [person.id, person])); if (orderedIds.length !== previous.length || new Set(orderedIds).size !== previous.length || orderedIds.some(id => !byId.has(id))) throw new Error('Staff order no longer matches the Team Directory. Refresh and try again.'); setStaff(orderedIds.map(id => byId.get(id)!)); try { setStaff(await staffApi.reorder(orderedIds)); setToast('Shared staff display order saved.') } catch (error) { setStaff(previous); throw error } }
 const navigate = (destination: string) => { if (!accessiblePageSet.has(destination)) return; if (page === 'Duty Roster' && rosterUnsaved && !window.confirm('You have unsaved Duty Roster changes. Leave this page and discard them?')) return; if (page === 'Reports' && reportsUnsaved && !window.confirm('You have unsaved Daily Report changes. Leave Reports and discard them?')) return; if (destination === 'Maintenance') setMaintenanceTargetId(null); if (destination === 'Leave Planner') setLeavePlannerTarget(null); setPage(destination); setMobileNavigationOpen(false) }
 const pageContext = page === 'Staff Management' ? staffPageContext : visibleNavigation.find(item => item.label === page)?.eyebrow || 'OPERATIONS'
 return <div className="app-shell">
{mobileNavigationOpen && <button className="navigation-backdrop" aria-label="Close navigation menu" onClick={() => setMobileNavigationOpen(false)} />}
<aside id="application-navigation" className={`app-sidebar${mobileNavigationOpen ? ' mobile-open' : ''}`}>
<div className="brand">
<BrandWordmark className="sidebar-wordmark" />
<IconAction icon="close" className="drawer-close" label="Close navigation menu" onClick={() => setMobileNavigationOpen(false)}/>
</div>
<nav aria-label="Application modules">{visibleNavigation.map(item => <button key={item.label} type="button" aria-current={page === item.label ? 'page' : undefined} aria-label={item.label} title={item.label} onClick={() => navigate(item.label)} className={page === item.label ? 'selected' : ''}>
<span className="nav-icon" aria-hidden="true">{item.icon}</span>
<span className="nav-label">{item.label}</span>
</button>)}</nav>
<div className="sidebar-footer">Siyam World Maldives<br/>
<small>Venue operations</small>
</div>
</aside>
<main className={`${moduleThemeClass(page)}${page === 'Incentives & Bill Tips' ? ' financial-main' : ''}`}>
<div className="mobile-topbar">
<button className="menu-button" type="button" aria-label="Open navigation menu" title="Open navigation menu" aria-expanded={mobileNavigationOpen} aria-controls="application-navigation" onClick={() => setMobileNavigationOpen(true)}>☰</button>
<div className="mobile-brand">
<BrandWordmark className="mobile-wordmark" />
</div>
<AuthUserButton />
</div>
<header className={`page-header${page === 'Reports' ? ' reports-header' : ''}${page === 'Staff Management' ? ' staff-management-header' : ''}${page === 'Training' ? ' training-page-header' : ''}${page === 'Guest Occasions' ? ' guest-occasions-page-header' : ''}${page === 'Incentives & Bill Tips' ? ' financial-page-header' : ''}${page === 'Customization Center' ? ' customization-page-header' : ''}`}>
<div>
<p className="eyebrow">{pageContext}</p>
<h1>{page}</h1>
</div>
<div className="header-actions">{page === 'Reports' && <span className="report-header-date">{reportHeaderDate}</span>}<AuthUserButton />
</div>
</header>
{toast && <div className="toast" role="status" aria-live="polite">{toast}<IconAction icon="close" label="Dismiss notification" onClick={() => setToast('')}/>
</div>}
{page === 'My Timesheet' && accessiblePageSet.has(page) && <MyTimesheetPage />}
{page === 'Dashboard' && accessiblePageSet.has(page) && <Dashboard employeeSafe={employeeSafeAccess} userDisplayName={user.displayName} staff={staff} dutyOptions={dutyOptions} bookingStatuses={configuration.bookingStatuses} occasionTypes={configuration.occasionTypes} maintenanceStatuses={configuration.maintenanceStatuses} onRoster={() => navigate('Duty Roster')} onBookings={() => navigate('Bookings')} onOccasions={() => navigate('Guest Occasions')} onTraining={() => navigate('Training')} onMaintenance={recordId => { if (!accessiblePageSet.has('Maintenance')) return; setMaintenanceTargetId(recordId); setPage('Maintenance') }} />}
{page === 'Staff Management' && accessiblePageSet.has(page) && <StaffManagement staff={staff} configuration={configuration} loading={staffLoading} error={staffError} onRetry={loadStaff} onSave={updateStaff} onReorder={reorderStaff} onToast={setToast} onAddStaff={() => setShowStaff(true)} onOpenLeaveHistory={staffId => { if (!accessiblePageSet.has('Leave Planner')) return; setLeavePlannerTarget({ view: 'history', staffId }); setPage('Leave Planner') }} onSectionContextChange={setStaffPageContext} canManageStaff={user.permissionKeys.includes('manage_staff')} canManageMembership={user.permissionKeys.includes('manage_staff_membership_baseline')} canManageAccounts={user.permissionKeys.includes('manage_users')} canManageTimesheets={user.permissionKeys.includes('manage_timesheets')} readOnly={employeeSafeAccess} selfStaffId={user.staffId} />}
 {page === 'Duty Roster' && accessiblePageSet.has(page) && <DutyRosterPage staff={staff} dutyOptions={dutyOptions} positions={configuration.positions} onToast={setToast} onDirtyChange={setRosterUnsaved} onSaveDutyCode={option => saveStaffConfiguration('duty-codes', option)} onReorderDutyCodes={reorderDutyCodes} onRemoveDutyCode={removeDutyCode} readOnly={employeeSafeAccess} />}
{page === 'Leave Planner' && accessiblePageSet.has(page) && <LeavePlannerWorkspace staff={staff} configuration={configuration} onActivateDutyCode={activateDutyCode} initialView={leavePlannerTarget?.view} initialStaffId={leavePlannerTarget?.staffId} selfStaffId={employeeSafeAccess ? user.staffId : null} />}
{page === 'Training' && accessiblePageSet.has(page) && (employeeSafeAccess ? <EmployeeSafeModule page={page} /> : <TrainingPage staff={staff} configuration={{ categories: configuration.trainingCategories, statuses: configuration.trainingStatuses, attendanceStatuses: configuration.trainingAttendanceStatuses, ...trainingCustomization }} onToast={setToast} />)}
{page === 'Bookings' && accessiblePageSet.has(page) && (employeeSafeAccess ? <EmployeeSafeModule page={page} /> : <BookingsPage staff={staff} configuration={{ statuses: configuration.bookingStatuses, sources: configuration.bookingSources, tables: configuration.restaurantTables, tableRanges: configuration.restaurantTableRanges, walkInFields: configuration.bookingWalkInFields, occasionTypes: configuration.occasionTypes }} onToast={setToast} initialBooking={reportBooking} />)}
{page === 'Guest Occasions' && accessiblePageSet.has(page) && (employeeSafeAccess ? <EmployeeSafeModule page={page} /> : <GuestOccasionsPage staff={staff} configuration={{ types: configuration.occasionTypes, statuses: configuration.occasionStatuses, tables: configuration.restaurantTables }} onToast={setToast} />)}
{page === 'Incentives & Bill Tips' && accessiblePageSet.has(page) && (employeeSafeAccess ? <EmployeeSafeModule page={page} /> : <IncentivesBillTipsPage staff={staff} configuration={{ items: configuration.chargeableItems, statuses: configuration.chargeableStatuses, tables: configuration.restaurantTables }} onToast={setToast} />)}
{page === 'Maintenance' && accessiblePageSet.has(page) && (employeeSafeAccess ? <EmployeeSafeModule page={page} /> : <MaintenancePage staff={staff} authenticatedStaffId={user.staffId} configuration={{ areas: configuration.maintenanceAreas, statuses: configuration.maintenanceStatuses }} focusedRecordId={maintenanceTargetId} onToast={setToast} />)}
{page === 'Reports' && accessiblePageSet.has(page) && (employeeSafeAccess ? <EmployeeSafeModule page={page} /> : <ReportsPage onToast={setToast} onPeriodLabelChange={setReportHeaderDate} onUnsavedChange={setReportsUnsaved} onOpenBooking={(id,date) => { if (!accessiblePageSet.has('Bookings')) return; if (reportsUnsaved && !window.confirm('You have unsaved Daily Report changes. Open Bookings and discard them?')) return; setReportBooking({ id, date }); setPage('Bookings') }} />)}
 {page === 'Customization Center' && accessiblePageSet.has(page) && <CustomizationCenter configuration={configuration} trainingCustomization={trainingCustomization} staff={staff} onTrainingChanged={applyTrainingConfiguration} onSaveBooking={saveBookingConfiguration} onResetWalkIn={resetWalkInConfiguration} onSaveChargeable={saveChargeableConfiguration} onSaveGuestOccasion={saveGuestOccasionConfiguration} onSaveMaintenance={saveMaintenanceConfiguration} />}
{!['My Timesheet','Dashboard','Staff Management','Duty Roster','Leave Planner','Training','Bookings','Guest Occasions','Incentives & Bill Tips','Maintenance','Reports','Customization Center'].includes(page) && <ComingSoon page={page} />}</main>{showStaff && !employeeSafeAccess && accessiblePageSet.has('Staff Management') && <StaffForm title="Add staff member" configuration={configuration} onClose={() => setShowStaff(false)} onSave={async record => { await updateStaff(record); setShowStaff(false) }} />}</div>
}
type CustomizationCategory = 'bookings' | 'training' | 'guest-experience' | 'commercial' | 'maintenance' | 'platform'
const customizationCategories: Array<{ id: CustomizationCategory; label: string }> = [
 { id: 'bookings', label: 'Bookings' },
 { id: 'training', label: 'Training' },
 { id: 'guest-experience', label: 'Guest Experience' },
 { id: 'commercial', label: 'Chargeable' },
 { id: 'maintenance', label: 'Maintenance' }
]
function CustomizationCenter({ configuration, trainingCustomization, staff, onTrainingChanged, onSaveBooking, onResetWalkIn, onSaveChargeable, onSaveGuestOccasion, onSaveMaintenance }: { configuration: typeof config; trainingCustomization: TrainingCustomization; staff: Staff[]; onTrainingChanged: (training: Awaited<ReturnType<typeof trainingApi.configuration>>) => void; onSaveBooking: (group: 'statuses' | 'sources' | 'tables' | 'tableRanges' | 'walkInFields', option: ConfigOption) => Promise<void>; onResetWalkIn: () => Promise<void>; onSaveChargeable: (group: 'items' | 'statuses' | 'wine-catalog', option: ConfigOption) => Promise<void>; onSaveGuestOccasion: (group: 'types' | 'statuses', option: ConfigOption) => Promise<void>; onSaveMaintenance: (group: 'areas' | 'statuses', option: ConfigOption) => Promise<void> }) {
 const { user } = useAuth()
 const [category, setCategory] = useState<CustomizationCategory>('bookings')
 const categories = [...customizationCategories.filter(item => item.id !== 'platform' && canAccessCustomizationCategory(user, item.id)), ...(user.isOwner ? [{ id: 'platform' as const, label: 'Platform' }] : [])]
 useEffect(() => { if (!categories.some(item => item.id === category)) setCategory(categories[0]?.id || 'bookings') }, [categories, category])
 return <section className="customization-center">
 <nav className={`customization-category-nav${categories.length === 7 ? ' seven-categories' : ''}`} aria-label="Customization categories">{categories.map(item => <button key={item.id} type="button" className={category === item.id ? 'selected' : ''} aria-current={category === item.id ? 'page' : undefined} onClick={() => setCategory(item.id)}>{item.label}</button>)}</nav>
 <div className="customization-category-panel" aria-label={`${categories.find(item => item.id === category)?.label} configuration`}>
 {category === 'bookings' && <BookingConfigurationManager configuration={{ statuses: configuration.bookingStatuses, sources: configuration.bookingSources, tables: configuration.restaurantTables, tableRanges: configuration.restaurantTableRanges, walkInFields: configuration.bookingWalkInFields }} onSave={onSaveBooking} onResetWalkIn={onResetWalkIn} />}
 {category === 'training' && <TrainingConfigurationManager staff={staff} configuration={{ categories: configuration.trainingCategories, statuses: configuration.trainingStatuses, attendanceStatuses: configuration.trainingAttendanceStatuses, ...trainingCustomization }} onChanged={onTrainingChanged} />}
 {category === 'guest-experience' && <GuestOccasionConfigurationManager configuration={{ types: configuration.occasionTypes, statuses: configuration.occasionStatuses }} onSave={onSaveGuestOccasion} />}
 {category === 'commercial' && <ChargeableConfigurationManager configuration={{ items: configuration.chargeableItems, statuses: configuration.chargeableStatuses, wineCatalog: configuration.wineSpiritCatalog }} onSave={onSaveChargeable} />}
 {category === 'maintenance' && <MaintenanceConfigurationManager configuration={{ areas: configuration.maintenanceAreas, statuses: configuration.maintenanceStatuses }} onSave={onSaveMaintenance} />}
 {category === 'platform' && user.isOwner && <DatabaseHealthPanel />}
 </div>
 </section>
}
function StaffManagement({ staff, configuration, loading, error, onRetry, onSave, onReorder, onToast, onAddStaff, onOpenLeaveHistory, onSectionContextChange, canManageStaff, canManageMembership, canManageAccounts, canManageTimesheets, readOnly = false, selfStaffId = null }: { staff: Staff[]; configuration: typeof config; loading: boolean; error: string; onRetry: () => Promise<void>; onSave: (staff: Staff) => Promise<void>; onReorder: (orderedIds: string[]) => Promise<void>; onToast: (message: string) => void; onAddStaff: () => void; onOpenLeaveHistory: (staffId: string) => void; onSectionContextChange: (context: string) => void; canManageStaff: boolean; canManageMembership: boolean; canManageAccounts: boolean; canManageTimesheets: boolean; readOnly?: boolean; selfStaffId?: string | null }) {
 const [section, setSection] = useState<'directory' | 'profile' | 'membership' | 'accounts' | 'timesheets'>('directory'); const [query, setQuery] = useState(''); const [position, setPosition] = useState('all'); const [employmentStatus, setEmploymentStatus] = useState('all'); const [sort, setSort] = useState<'display' | 'name' | 'number' | 'joinDate'>('display'); const [filtersOpen, setFiltersOpen] = useState(false); const [editor, setEditor] = useState<Staff | 'new' | null>(null); const [viewer, setViewer] = useState<Staff | null>(null); const [archiveCandidate, setArchiveCandidate] = useState<Staff | null>(null); const [archiving, setArchiving] = useState(false); const [todayRoster, setTodayRoster] = useState<RosterEntry[]>([]); const [employeeSnapshot, setEmployeeSnapshot] = useState<EmployeeAccessSnapshot | null>(null); const [directoryOrder, setDirectoryOrder] = useState(staff); const [draggingStaffId, setDraggingStaffId] = useState<string | null>(null); const [staffDropTarget, setStaffDropTarget] = useState<{ id: string; after: boolean } | null>(null); const [savingOrder, setSavingOrder] = useState(false); const directoryOrderRef = useRef(staff); const staffPointer = useRef<{ id: string; pointerId: number; startX: number; startY: number; active: boolean; targetId: string | null; targetAfter: boolean; timer: number } | null>(null)
 useEffect(() => { onSectionContextChange(section === 'membership' ? 'TEAM MEMBERSHIP' : section === 'timesheets' ? 'TIMESHEETS' : section === 'profile' ? 'MY PROFILE' : 'TEAM DIRECTORY') }, [section, onSectionContextChange])
 useEffect(() => { let current = true; const load = readOnly ? staffAccessApi.snapshot(serviceDate()).then(snapshot => { if (current) { setEmployeeSnapshot(snapshot); setTodayRoster(snapshot.dashboard.roster) } }) : operationsApi.roster(serviceDate(), serviceDate()).then(records => { if (current) setTodayRoster(records) }); void load.catch(() => { if (current) setTodayRoster([]) }); return () => { current = false } }, [staff, readOnly])
 useEffect(() => { if (draggingStaffId || savingOrder) return; directoryOrderRef.current = staff; setDirectoryOrder(staff) }, [staff, draggingStaffId, savingOrder])
 const effectiveConfiguration = readOnly && employeeSnapshot ? { ...configuration, dutyCodes: employeeSnapshot.dashboard.dutyOptions, employmentStatuses: employeeSnapshot.dashboard.employmentStatuses, positions: employeeSnapshot.dashboard.positions } : configuration
 const statusOption = (value: string) => effectiveConfiguration.employmentStatuses.find(option => option.value === value)
 const dutyFor = (person: Staff) => todayRoster.find(entry => entry.staffId === person.id)
 const dutyOptionFor = (person: Staff) => effectiveConfiguration.dutyCodes.find(option => option.value === dutyFor(person)?.dutyCode)
 const positionLabel = (person: Staff) => designationLabel(person.position, effectiveConfiguration.positions)
 const visibleStaff = directoryOrder.filter(person => (position === 'all' || person.position === position) && (employmentStatus === 'all' || person.employmentStatus === employmentStatus) && staffDirectorySearchText(person, effectiveConfiguration.positions).includes(query.toLowerCase())).sort((a, b) => sort === 'display' ? 0 : sort === 'number' ? a.number.localeCompare(b.number) : sort === 'joinDate' ? (a.joinDate || '').localeCompare(b.joinDate || '') : a.name.localeCompare(b.name))
 const operationalStaff = staff.filter(person => person.assignmentEligible)
 const selfStaff = employeeSnapshot?.self || staff.find(person => person.id === selfStaffId) || null
 const workingToday = new Set(operationalStaff.filter(person => dutyOptionFor(person)?.metadata?.countsAsWorking).map(person => person.id)).size
 const offToday = new Set(operationalStaff.filter(person => ['off', 'publicHoliday'].includes(dutyOptionFor(person)?.metadata?.dutyClassification || '')).map(person => person.id)).size
 const onLeave = new Set(operationalStaff.filter(person => { const classification = dutyOptionFor(person)?.metadata?.dutyClassification; return isLeaveClassification(classification) && classification !== 'off' }).map(person => person.id)).size
 const summaryFigure = (value: number) => <strong aria-label={String(value)}>{String(value).split('').map((digit, index) => digit === '0' ? <span className="staff-summary-zero" aria-hidden="true" key={index}>0</span> : digit)}</strong>
 const archive = async (person: Staff) => { setArchiving(true); try { await onSave({ ...person, employmentStatus: 'inactive', resignationDate: person.resignationDate || serviceDate() }); setArchiveCandidate(null); setViewer(null); onToast(`${person.name} was archived. Historical operational records were preserved.`) } catch (saveError) { onToast(saveError instanceof Error ? saveError.message : 'Unable to archive staff member.') } finally { setArchiving(false) } }
 const moveStaff = (id: string, targetId: string, after: boolean) => { const current = directoryOrderRef.current; const source = current.find(item => item.id === id); if (!source || id === targetId) return current; const without = current.filter(item => item.id !== id); const target = without.findIndex(item => item.id === targetId); if (target < 0) return current; const next = [...without]; next.splice(target + (after ? 1 : 0), 0, source); directoryOrderRef.current = next; setDirectoryOrder(next); return next }
 const persistStaffOrder = async (next: Staff[]) => { if (savingOrder || next.map(item => item.id).join('|') === staff.map(item => item.id).join('|')) return; setSavingOrder(true); try { await onReorder(next.map(person => person.id)) } catch (saveError) { directoryOrderRef.current = staff; setDirectoryOrder(staff); const detail = saveError instanceof Error ? saveError.message : 'Unable to save the new staff order.'; onToast(`${detail} The previous staff order was restored.`) } finally { setSavingOrder(false) } }
 const moveStaffFromPoint = (x: number, y: number) => { const state = staffPointer.current; if (!state?.active) return; const row = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-staff-row-id]'); if (!row?.dataset.staffRowId || row.dataset.staffRowId === state.id) return; const bounds = row.getBoundingClientRect(); state.targetId = row.dataset.staffRowId; state.targetAfter = y >= bounds.top + bounds.height / 2; setStaffDropTarget({ id: state.targetId, after: state.targetAfter }) }
 const staffPointerDown = (event: ReactPointerEvent<HTMLButtonElement>, id: string) => { if (savingOrder) return; event.stopPropagation(); setSort('display'); setStaffDropTarget(null); const handle = event.currentTarget; const capture = () => { try { handle.setPointerCapture(event.pointerId) } catch { /* Synthetic accessibility tests may not own a native pointer. */ } }; const state = { id, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, active: event.pointerType === 'mouse', targetId: null, targetAfter: false, timer: 0 }; staffPointer.current = state; if (state.active) { event.preventDefault(); capture(); setDraggingStaffId(id) } else state.timer = window.setTimeout(() => { state.active = true; capture(); setDraggingStaffId(id) }, 350) }
 const staffPointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => { const state = staffPointer.current; if (!state || state.pointerId !== event.pointerId) return; if (!state.active && Math.hypot(event.clientX - state.startX, event.clientY - state.startY) > 8) { window.clearTimeout(state.timer); staffPointer.current = null; return } if (state.active) { event.preventDefault(); moveStaffFromPoint(event.clientX, event.clientY) } }
 const staffPointerEnd = (event: ReactPointerEvent<HTMLButtonElement>) => { const state = staffPointer.current; if (!state || state.pointerId !== event.pointerId) return; window.clearTimeout(state.timer); staffPointer.current = null; setDraggingStaffId(null); setStaffDropTarget(null); if (state.active && state.targetId) void persistStaffOrder(moveStaff(state.id, state.targetId, state.targetAfter)) }
 const staffPointerCancel = (event: ReactPointerEvent<HTMLButtonElement>) => { const state = staffPointer.current; if (!state || state.pointerId !== event.pointerId) return; window.clearTimeout(state.timer); staffPointer.current = null; setDraggingStaffId(null); setStaffDropTarget(null) }
 const staffKeyboardMove = (event: ReactKeyboardEvent<HTMLButtonElement>, id: string) => { if (!['ArrowUp', 'ArrowDown'].includes(event.key) || savingOrder) return; event.preventDefault(); setSort('display'); const index = directoryOrderRef.current.findIndex(item => item.id === id); const target = event.key === 'ArrowUp' ? index - 1 : index + 1; if (target < 0 || target >= directoryOrderRef.current.length) return; const next = moveStaff(id, directoryOrderRef.current[target].id, event.key === 'ArrowDown'); void persistStaffOrder(next) }
 const staffDragHandle = (person: Staff) => canManageStaff ? <IconAction icon="grip" label={`Move ${person.name}`} className="direct-staff-drag-handle" disabled={savingOrder} title="Drag to reorder staff; touch and hold on mobile; use Arrow Up or Arrow Down with the keyboard" onPointerDown={event => staffPointerDown(event, person.id)} onPointerMove={staffPointerMove} onPointerUp={staffPointerEnd} onPointerCancel={staffPointerCancel} onKeyDown={event => staffKeyboardMove(event, person.id)} /> : null
 return <>{loading && <section className="panel inline-state">
<p>Loading staff records…</p>
</section>}{error && <section className="panel inline-state error-state">
<p>{error}</p>
<ActionButton icon="refresh" onClick={() => void onRetry()}>Try again</ActionButton>
</section>}{!loading && !error && <>
<div className={`staff-section-bar${readOnly ? ' employee-staff-section-bar' : ''}`}><nav className="staff-section-tabs" aria-label="Staff Management sections"><button className={section === 'directory' ? 'selected' : ''} aria-pressed={section === 'directory'} onClick={() => setSection('directory')}>Team Directory</button>{readOnly && <button className={section === 'profile' ? 'selected' : ''} aria-pressed={section === 'profile'} onClick={() => setSection('profile')}>My Profile</button>}{readOnly && <button className={section === 'timesheets' ? 'selected' : ''} aria-pressed={section === 'timesheets'} onClick={() => setSection('timesheets')}>Timesheet</button>}{canManageTimesheets && <button className={section === 'timesheets' ? 'selected' : ''} aria-pressed={section === 'timesheets'} onClick={() => setSection('timesheets')}>Timesheets</button>}{canManageMembership && <button className={section === 'membership' ? 'selected' : ''} aria-pressed={section === 'membership'} onClick={() => setSection('membership')}>Team Membership</button>}{canManageAccounts && <button className={section === 'accounts' ? 'selected' : ''} aria-pressed={section === 'accounts'} onClick={() => setSection('accounts')}>Account Management</button>}</nav>{section === 'directory' && canManageStaff && <ActionButton variant="primary" icon="add" className="staff-section-add" onClick={onAddStaff}>Add Staff Member</ActionButton>}</div>
{readOnly && section === 'timesheets' && <section className="employee-staff-timesheet" aria-label="Staff Timesheet"><div className="employee-staff-section-title"><p className="eyebrow">EMPLOYEE SELF SERVICE</p><h2>Staff Timesheet</h2></div><MyTimesheetPage /></section>}
{section === 'directory' && <div className="staff-management-directory-layout"><div className="staff-directory-page employee-staff-directory-column">
<section className="staff-summary">
<article className="panel"><span>Total Staff</span>{summaryFigure(staff.length)}</article>
<article className="panel"><span>Working Today</span>{summaryFigure(workingToday)}</article>
<article className="panel"><span>Off Today</span>{summaryFigure(offToday)}</article>
<article className="panel"><span>On Leave</span>{summaryFigure(onLeave)}</article>
</section>
<section className="panel staff-panel">
<div className="staff-tools">
<div className="staff-search-row"><label className="staff-control-card staff-search-card"><input aria-label="Search staff" value={query} onChange={event => setQuery(event.target.value)} placeholder="Search staff name or number" /></label><ActionButton className="staff-filter-toggle" icon="filter" compact aria-expanded={filtersOpen} aria-controls="staff-directory-filters" onClick={() => setFiltersOpen(open => !open)}>Filters{[position !== 'all', employmentStatus !== 'all', sort !== 'display'].filter(Boolean).length ? ` (${[position !== 'all', employmentStatus !== 'all', sort !== 'display'].filter(Boolean).length})` : ''}</ActionButton></div>
<div id="staff-directory-filters" className={`staff-filter-fields${filtersOpen ? ' open' : ''}`}>
<div className="staff-control-card staff-filter-card"><StaffDirectorySelect label="Filter by position" value={position} onChange={setPosition} options={[{ value: 'all', label: 'All designations' }, ...effectiveConfiguration.positions.filter(option => option.active).map(option => ({ value: option.value, label: option.label }))]} /></div>
<div className="staff-control-card staff-filter-card"><StaffDirectorySelect label="Filter by employment status" value={employmentStatus} onChange={setEmploymentStatus} options={[{ value: 'all', label: 'All employment statuses' }, ...effectiveConfiguration.employmentStatuses.filter(option => option.active).map(option => ({ value: option.value, label: option.label }))]} /></div>
<div className="staff-control-card staff-filter-card"><StaffDirectorySelect label="Sort staff" value={sort} onChange={value => setSort(value as typeof sort)} options={[{ value: 'display', label: 'Staff display order' }, { value: 'name', label: 'Sort by name' }, { value: 'number', label: 'Sort by Employee ID' }, { value: 'joinDate', label: 'Sort by joining date' }]} /></div>
</div>
</div>
<div className="staff-table-wrap" tabIndex={0} aria-label="Staff records table">
<table className="staff-table">
<colgroup>
<col className="staff-col-name" />
<col className="staff-col-number" />
<col className="staff-col-designation" />
<col className="staff-col-status" />
<col className="staff-col-today" />
<col className="staff-col-joined" />
<col className="staff-col-actions" />
</colgroup>
<thead>
<tr>
<th>Staff</th>
<th>Employee ID</th>
<th>Designation</th>
<th>Status</th>
<th>Today</th>
<th>Date of Joining</th>
  <th>Actions</th>
</tr>
</thead>
<tbody>{visibleStaff.map(person => <tr key={person.id} data-staff-row-id={person.id} className={`${draggingStaffId === person.id ? 'is-dragging ' : ''}${staffDropTarget?.id === person.id ? staffDropTarget.after ? 'drop-after' : 'drop-before' : ''}`.trim() || undefined}>
<td className="staff-name-cell"><div className="staff-table-identity">{staffDragHandle(person)}<b>{person.name}</b></div></td>
<td>{person.number}</td>
<td className="staff-designation">{positionLabel(person)}</td>
<td>
<span className="badge staff-status" style={{ borderColor: statusOption(person.employmentStatus)?.color, color: statusOption(person.employmentStatus)?.color }}>{statusOption(person.employmentStatus)?.label || person.employmentStatus}</span>
</td>
<td><span className={`today-duty${dutyOptionFor(person) ? '' : ' unassigned'}`} style={dutyOptionFor(person) ? { backgroundColor: dutyOptionFor(person)?.color, borderColor: dutyOptionFor(person)?.color, color: readableDutyText(dutyOptionFor(person)?.color) } : undefined} title={dutyOptionFor(person) ? `${dutyDisplayCode(dutyOptionFor(person))} · ${dutyOptionFor(person)?.label}` : 'No duty assigned'}>{dutyOptionFor(person) ? dutyDisplayCode(dutyOptionFor(person)) : 'Unassigned'}</span></td>
<td>{person.joinDate ? formatDate(person.joinDate) : 'Private'}</td>
<td className="staff-row-actions-cell">
<div className="staff-row-icon-actions"><IconAction icon="user" label={`View profile for ${person.name}`} data-staff-action="view" onClick={() => setViewer(person)} /></div>
</td>
</tr>)}</tbody>
</table>{visibleStaff.length === 0 && <div className="inline-empty">No staff records match the current search or filters.</div>}</div><div className="staff-mobile-cards">{visibleStaff.map(person => <article className={`staff-mobile-card${draggingStaffId === person.id ? ' is-dragging' : ''}${staffDropTarget?.id === person.id ? staffDropTarget.after ? ' drop-after' : ' drop-before' : ''}`} data-staff-row-id={person.id} key={person.id}><header><div className="staff-mobile-identity">{staffDragHandle(person)}<span><b>{person.name}</b><small>{person.number}</small></span></div><span className="badge staff-status" style={{ borderColor: statusOption(person.employmentStatus)?.color, color: statusOption(person.employmentStatus)?.color }}>{statusOption(person.employmentStatus)?.label || person.employmentStatus}</span></header><dl><div className="staff-mobile-designation"><dt>Designation</dt><dd>{positionLabel(person)}</dd></div><div className="staff-mobile-joined"><dt>Joined</dt><dd>{person.joinDate ? formatDate(person.joinDate) : 'Private'}</dd></div><div className="staff-mobile-duty"><dt>Today</dt><dd><span className={`today-duty${dutyOptionFor(person) ? '' : ' unassigned'}`} style={dutyOptionFor(person) ? { backgroundColor: dutyOptionFor(person)?.color, borderColor: dutyOptionFor(person)?.color, color: readableDutyText(dutyOptionFor(person)?.color) } : undefined}>{dutyOptionFor(person) ? dutyDisplayCode(dutyOptionFor(person)) : 'Unassigned'}</span></dd></div><div className="staff-mobile-profile-action"><dt>Profile</dt><dd><span className="staff-row-icon-actions"><IconAction icon="user" label={`View profile for ${person.name}`} data-staff-action="view" onClick={() => setViewer(person)} /></span></dd></div></dl></article>)}</div>
</section></div></div>}{readOnly && section === 'profile' && selfStaff && <section className="employee-profile-submodule" aria-label="My Profile"><StaffProfileDrawer inline staff={selfStaff} configuration={effectiveConfiguration} onClose={() => undefined} onEdit={() => undefined} onArchive={() => undefined} onViewLeaveHistory={() => onOpenLeaveHistory(selfStaff.id)} readOnly isOwnProfile employeeLeave={employeeSnapshot?.leave} /></section>}{!readOnly && editor && <StaffForm title={editor === 'new' ? 'Add Staff Member' : 'Edit Staff Member'} staff={editor === 'new' ? undefined : editor} configuration={configuration} onClose={() => setEditor(null)} onSave={async record => { await onSave(record); setEditor(null) }} />}{viewer && <StaffProfileDrawer staff={viewer} configuration={effectiveConfiguration} onClose={() => setViewer(null)} onEdit={() => { if (readOnly) return; setEditor(viewer); setViewer(null) }} onArchive={() => { if (!readOnly) setArchiveCandidate(viewer) }} onViewLeaveHistory={() => { if (readOnly && viewer.id !== selfStaffId) return; onOpenLeaveHistory(viewer.id); setViewer(null) }} readOnly={readOnly} isOwnProfile={viewer.id === selfStaffId} employeeLeave={viewer.id === selfStaffId ? employeeSnapshot?.leave : undefined} />}{!readOnly && archiveCandidate && <Modal title="Archive staff member?" onClose={() => { if (!archiving) setArchiveCandidate(null) }} className="staff-archive-confirm-modal" showClose={false} closeOnBackdrop closeOnEscape lockBackgroundScroll><div className="staff-archive-confirm-copy"><p>This removes the employee from new operational assignments while preserving historical records and audit links.</p><dl><div><dt>Employee</dt><dd>{archiveCandidate.name}</dd></div><div><dt>Employee ID</dt><dd>{archiveCandidate.number}</dd></div></dl><p className="staff-archive-warning">This action does not delete roster, booking, leave, timesheet, or financial history.</p></div><div className="form-actions"><ActionButton disabled={archiving} onClick={() => setArchiveCandidate(null)}>Cancel</ActionButton><ActionButton variant="primary" icon="archive" className="staff-archive-confirm" disabled={archiving} onClick={() => void archive(archiveCandidate)}>{archiving ? 'Archiving…' : 'Archive Staff'}</ActionButton></div></Modal>}{section === 'timesheets' && !readOnly && canManageTimesheets && <ManagerTimesheets />}{section === 'membership' && canManageMembership && <StaffMembershipBaselinePanel staff={staff} employmentStatuses={configuration.employmentStatuses} />}{section === 'accounts' && canManageAccounts && <StaffAccountManagement onToast={onToast} />}</>}</>
}
function StaffForm({ title, staff, configuration, onClose, onSave }: { title: string; staff?: Staff; configuration: typeof config; onClose: () => void; onSave: (staff: Staff) => Promise<void> }) {
 const initial = useRef<Staff>(staff || { id: crypto.randomUUID(), name: '', number: '', position: configuration.positions.find(option => option.active)?.value || '', nationality: '', division: 'Food & Beverage', department: 'F&B Service', outlet: 'Andalucía', identityDocumentNumber: '', employmentStatus: configuration.employmentStatuses.find(option => option.value === 'active' && option.active)?.value || configuration.employmentStatuses.find(option => option.active)?.value || '', joinDate: serviceDate() })
 const [form, setForm] = useState<Staff>(initial.current); const [errors, setErrors] = useState<Record<string, string>>({}); const [saving, setSaving] = useState(false); const [saveError, setSaveError] = useState('')
 const change = (field: keyof Staff, value: string) => setForm(current => ({ ...current, [field]: value }))
 const inactiveStage = configuration.employmentStatuses.find(option => option.value === form.employmentStatus)?.metadata?.employmentStage === 'inactive'
 const dirty = JSON.stringify(form) !== JSON.stringify(initial.current)
 const requestDismiss = () => { if (saving) return; if (dirty && !window.confirm('Discard unsaved staff changes?')) return; onClose() }
 const submit = async (event: FormEvent) => { event.preventDefault(); const nextErrors: Record<string, string> = {}; if (!form.number.trim()) nextErrors.number = 'Employee ID is required.'; if (!form.name.trim()) nextErrors.name = 'Name is required.'; if (!form.position) nextErrors.position = 'Designation is required.'; if (!form.employmentStatus) nextErrors.employmentStatus = 'Employment status is required.'; if (!form.joinDate || Number.isNaN(Date.parse(`${form.joinDate}T00:00:00Z`))) nextErrors.joinDate = 'A valid date of joining is required.'; if (form.resignationDate && form.joinDate && form.resignationDate < form.joinDate) nextErrors.resignationDate = 'Resignation date cannot be before the joining date.'; setErrors(nextErrors); if (Object.keys(nextErrors).length) return; setSaving(true); setSaveError(''); try { await onSave({ ...form, name: form.name.trim(), number: form.number.trim(), nationality: form.nationality.trim(), division: form.division.trim(), department: form.department.trim(), outlet: form.outlet.trim() || 'Andalucía', identityDocumentNumber: form.identityDocumentNumber.trim(), resignationDate: inactiveStage ? form.resignationDate : undefined }) } catch (error) { setSaveError(error instanceof Error ? error.message : 'Unable to save staff member.') } finally { setSaving(false) } }
 return <Modal title={title} onClose={requestDismiss} wide className="staff-edit-modal" showClose={false} closeOnBackdrop closeOnEscape lockBackgroundScroll headerContent={<p className="staff-edit-intro">Update the employee identity, role and operational assignment.</p>}>
<form className="staff-form staff-profile-form" onSubmit={event => void submit(event)}>
<div className="staff-edit-scroll"><section className="staff-edit-section"><p className="eyebrow">IDENTITY &amp; ROLE</p><div className="staff-edit-grid">
<label>Employee ID<input value={form.number} onChange={event => change('number', event.target.value)} placeholder="e.g. SW2330" />{errors.number && <small className="field-error">{errors.number}</small>}</label>
<label>Name<input value={form.name} onChange={event => change('name', event.target.value)} placeholder="e.g. Kapil" />{errors.name && <small className="field-error">{errors.name}</small>}</label>
<label>Designation<select value={form.position} onChange={event => change('position', event.target.value)}>
<option value="">Select a position</option>{configuration.positions.filter(option => option.active || option.value === form.position).map(option => <option key={option.id} value={option.value}>{option.label}{option.active ? '' : ' (Inactive)'}</option>)}</select>{errors.position && <small className="field-error">{errors.position}</small>}</label>
<label>Employment status<select value={form.employmentStatus} onChange={event => change('employmentStatus', event.target.value)}>
<option value="">Select a status</option>{configuration.employmentStatuses.filter(option => option.active || option.value === form.employmentStatus).map(option => <option key={option.id} value={option.value}>{option.label}{option.active ? '' : ' (Inactive)'}</option>)}</select>{errors.employmentStatus && <small className="field-error">{errors.employmentStatus}</small>}</label>
<label>Date of joining<DateControl label="Date of joining" value={form.joinDate} onChange={event => change('joinDate', event.target.value)} />{errors.joinDate && <small className="field-error">{errors.joinDate}</small>}</label><label>Nationality<input value={form.nationality} onChange={event => change('nationality', event.target.value)} /></label></div></section>
<section className="staff-edit-section"><p className="eyebrow">OPERATIONAL DETAILS</p><div className="staff-edit-grid"><label>Division<input value={form.division} onChange={event => change('division', event.target.value)} /></label><label>Department<input value={form.department} onChange={event => change('department', event.target.value)} /></label><label>Outlet<input value={form.outlet} onChange={event => change('outlet', event.target.value)} /></label><label>ID / Passport No.<input value={form.identityDocumentNumber} onChange={event => change('identityDocumentNumber', event.target.value)} /></label>{inactiveStage && <label>Separation date<DateControl label="Separation date" value={form.resignationDate || ''} onChange={event => change('resignationDate', event.target.value)} />{errors.resignationDate && <small className="field-error">{errors.resignationDate}</small>}</label>}</div></section>{saveError && <p className="save-error staff-form-error">{saveError}</p>}</div><div className="form-actions">
<ActionButton type="button" onClick={requestDismiss}>Cancel</ActionButton>
<ActionButton type="submit" variant="primary" icon="save" disabled={saving}>{saving ? 'Saving…' : 'Save staff member'}</ActionButton>
</div>
</form>
</Modal>
}
function EmployeeProfileLeaveAvailability({ leave, onViewFull }: { leave: EmployeeLeaveView; onViewFull: () => void }) {
 const balances = [{ label: 'Annual Leave', remaining: leave.balance.annualLeave.remaining }, { label: 'Public Holiday', remaining: leave.balance.publicHoliday.remaining }, ...leave.balance.additionalLeave.map(item => ({ label: item.label, remaining: item.remaining }))]
 return <section className="staff-leave-profile"><div className="staff-leave-heading"><div><p className="eyebrow">LEAVE &amp; AVAILABILITY</p><small>Your authorized leave balances and booked periods.</small></div><span className="employee-readonly-pill">READ ONLY</span></div><div className="leave-summary-cards">{balances.map(item => <article key={item.label}><span>{item.label}</span><b>{item.remaining ?? '—'} days</b></article>)}<article className="booked"><span>Booked / Future</span><b>{leave.booked.reduce((total, item) => total + item.bookedDays, 0)} days</b></article></div><ActionButton className="leave-history-link" icon="chevron-right" iconPosition="end" compact onClick={onViewFull}>View My Leave</ActionButton></section>
}

function StaffProfileDrawer({ staff, configuration, onClose, onEdit, onArchive, onViewLeaveHistory, readOnly = false, isOwnProfile = false, employeeLeave, inline = false }: { staff: Staff; configuration: typeof config; onClose: () => void; onEdit: () => void; onArchive: () => void; onViewLeaveHistory: () => void; readOnly?: boolean; isOwnProfile?: boolean; employeeLeave?: EmployeeLeaveView; inline?: boolean }) {
 const status = configuration.employmentStatuses.find(option => option.value === staff.employmentStatus)
 const position = designationLabel(staff.position, configuration.positions)
 const item = (label: string, value: string) => <div key={label}><dt>{label}</dt><dd>{value || 'Not provided'}</dd></div>
 const employmentItems = readOnly && !isOwnProfile ? [['Name', staff.name], ['Employee ID', staff.number], ['Designation', position], ['Division', staff.division], ['Department', staff.department], ['Outlet', staff.outlet || 'Andalucía'], ['Employment Status', status?.label || staff.employmentStatus]] : [['Name', staff.name], ['Employee ID', staff.number], ['Designation', position], ['Date of Joining', staff.joinDate ? formatDate(staff.joinDate) : 'Not provided'], ['Nationality', staff.nationality], ['Division', staff.division], ['Department', staff.department], ['Outlet', staff.outlet || 'Andalucía'], ['ID / Passport No.', staff.identityDocumentNumber], ['Employment Status', status?.label || staff.employmentStatus]]
 const previousFocus = useRef<HTMLElement | null>(null); const onCloseRef = useRef(onClose)
 useEffect(() => { onCloseRef.current = onClose }, [onClose])
 useEffect(() => { if (inline) return; previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; const previousOverflow = document.body.style.overflow; document.body.style.overflow = 'hidden'; const keydown = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); onCloseRef.current() } }; document.addEventListener('keydown', keydown); return () => { document.removeEventListener('keydown', keydown); document.body.style.overflow = previousOverflow; previousFocus.current?.focus() } }, [inline])
 return <div className={inline ? 'employee-inline-profile' : 'staff-profile-overlay'} onPointerDown={event => { if (!inline && event.target === event.currentTarget) onClose() }}><aside className={`staff-profile-drawer${readOnly ? ' employee-readonly-profile' : ''}${inline ? ' employee-inline-profile-card' : ''}`} role={inline ? 'region' : 'dialog'} aria-modal={inline ? undefined : true} aria-label={`${inline ? 'My profile' : 'Staff profile'} for ${staff.name}`}><header className="staff-profile-header"><div className="staff-profile-heading"><p className="eyebrow">{inline ? 'MY PROFILE' : 'STAFF PROFILE'}</p><h2>{staff.name}</h2><div className="staff-profile-meta"><span>{position}</span><span aria-label={`Employee ID ${staff.number}`}>{staff.number}</span></div></div><StatusPill tone="navy" className="staff-status" style={{ borderColor: status?.color, color: status?.color }}>{status?.label || staff.employmentStatus}</StatusPill></header><div className="staff-profile-scroll"><div className="staff-profile-scroll-content"><section className="staff-profile-employment"><p className="eyebrow">EMPLOYMENT INFORMATION</p><dl className="staff-profile-grid">{employmentItems.map(([label, value]) => item(label, value))}</dl></section>{readOnly ? isOwnProfile && employeeLeave ? <EmployeeProfileLeaveAvailability leave={employeeLeave} onViewFull={onViewLeaveHistory} /> : null : <><StaffLeaveAvailability staff={staff} onViewFull={onViewLeaveHistory} /><StaffTrainingHistoryPanel staffId={staff.id} configuration={{ categories: configuration.trainingCategories, statuses: configuration.trainingStatuses, attendanceStatuses: configuration.trainingAttendanceStatuses }} /></>}</div></div><footer>{readOnly ? <><span className="employee-readonly-pill">READ ONLY</span>{!inline && <ActionButton onClick={onClose}>Close</ActionButton>}</> : <><ActionButton icon="edit" onClick={onEdit}>Edit Staff</ActionButton>{staff.assignmentEligible && <ActionButton className="staff-profile-archive" icon="archive" onClick={onArchive}>Archive Staff</ActionButton>}</>}</footer></aside></div>
}
function formatDate(value: string) { return new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }).format(new Date(`${value}T00:00:00`)) }
function formatRosterPeriod(start: string, end: string) { const startDate = new Date(`${start}T00:00:00`); const endDate = new Date(`${end}T00:00:00`); const sameMonth = startDate.getFullYear() === endDate.getFullYear() && startDate.getMonth() === endDate.getMonth(); const day = (date: Date) => new Intl.DateTimeFormat('en-GB', { day: '2-digit' }).format(date); const monthYear = (date: Date) => new Intl.DateTimeFormat('en-GB', { month: 'short', year: 'numeric' }).format(date); const dayMonth = (date: Date) => new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short' }).format(date); return sameMonth ? `${day(startDate)}–${day(endDate)} ${monthYear(endDate)}` : `${dayMonth(startDate)} – ${dayMonth(endDate)} ${endDate.getFullYear()}` }
const countsAsAttendanceException = (record: AttendanceRecord, statuses: ConfigOption[]) => Boolean(statuses.find(status => status.value === record.attendanceStatus)?.metadata?.countsAsException)
const dashboardGeometryStorageKey = () => {
 const width = window.innerWidth
 const band = width <= 360 ? '360' : width <= 390 ? '390' : width <= 430 ? '430' : width <= 768 ? '768' : width <= 1024 ? '1024' : width <= 1280 ? '1280' : '1440'
 return `andalucia-dashboard-stable-height-v1:${band}`
}
const storedDashboardHeight = () => { try { const height = Number(window.sessionStorage.getItem(dashboardGeometryStorageKey())); return Number.isFinite(height) && height > 0 ? height : null } catch { return null } }
const storeDashboardHeight = (height: number) => { try { window.sessionStorage.setItem(dashboardGeometryStorageKey(), String(Math.ceil(height))) } catch { /* Browser storage can be unavailable without affecting Dashboard rendering. */ } }
type DashboardLoadPayload = { roster: RosterEntry[]; bookings: BookingRecord[]; report: OperationalReport; maintenanceRecords: MaintenanceRecord[]; trainingSessions: TrainingSession[]; staff?: Staff[]; dutyOptions?: ConfigOption[]; bookingStatuses?: ConfigOption[]; occasionTypes?: ConfigOption[]; maintenanceStatuses?: ConfigOption[] }
const dashboardLoads = new Map<string, Promise<DashboardLoadPayload>>()
const loadDashboardPayload = (date: string, employeeSafe: boolean) => {
 const cacheKey = `${employeeSafe ? 'staff' : 'manager'}:${date}`
 const pending = dashboardLoads.get(cacheKey)
 if (pending) return pending
 const request: Promise<DashboardLoadPayload> = employeeSafe ? staffAccessApi.snapshot(date).then(({ dashboard, bookings, report, maintenance: maintenanceRecords }) => ({ roster: dashboard.roster, bookings, report, maintenanceRecords, trainingSessions: dashboard.training, staff: dashboard.staff, dutyOptions: dashboard.dutyOptions, bookingStatuses: dashboard.bookingStatuses, occasionTypes: dashboard.occasionTypes, maintenanceStatuses: dashboard.maintenanceStatuses })) : Promise.all([operationsApi.roster(date, date), bookingApi.list(date), reportingApi.report('today', date, date), maintenanceApi.list(), trainingApi.list()]).then(([roster, bookings, report, maintenanceRecords, trainingSessions]) => ({ roster, bookings, report, maintenanceRecords, trainingSessions }))
 dashboardLoads.set(cacheKey, request)
 const clear = () => { if (dashboardLoads.get(cacheKey) === request) dashboardLoads.delete(cacheKey) }
 void request.then(clear, clear)
 return request
}
function Dashboard({ employeeSafe, userDisplayName, staff, dutyOptions, bookingStatuses, occasionTypes, maintenanceStatuses, onRoster, onBookings, onOccasions, onTraining, onMaintenance }: { employeeSafe: boolean; userDisplayName: string; staff: Staff[]; dutyOptions: ConfigOption[]; bookingStatuses: ConfigOption[]; occasionTypes: ConfigOption[]; maintenanceStatuses: ConfigOption[]; onRoster: () => void; onBookings: () => void; onOccasions: () => void; onTraining: () => void; onMaintenance: (recordId: string) => void }) {
 const [dashboardDate, setDashboardDate] = useState(() => serviceDate()); const [dashboardTime, setDashboardTime] = useState(() => serviceTime()); const [loadedDate, setLoadedDate] = useState<string | null>(null); const [refreshKey, setRefreshKey] = useState(0); const [loading, setLoading] = useState(true); const [loadError, setLoadError] = useState('');
 const dashboardPageRef = useRef<HTMLDivElement>(null); const [loadingMinHeight, setLoadingMinHeight] = useState<number | null>(storedDashboardHeight)
 const [roster, setRoster] = useState<RosterEntry[]>([]); const [bookings, setBookings] = useState<BookingRecord[]>([])
 const [trainingSessions, setTrainingSessions] = useState<TrainingSession[]>([])
 const [report, setReport] = useState<OperationalReport | null>(null); const [maintenanceRecords, setMaintenanceRecords] = useState<MaintenanceRecord[]>([]); const [employeeDashboardData, setEmployeeDashboardData] = useState<Pick<DashboardLoadPayload, 'staff' | 'dutyOptions' | 'bookingStatuses' | 'occasionTypes' | 'maintenanceStatuses'> | null>(null)
 useEffect(() => { const dateTimer = window.setInterval(() => setDashboardDate(current => { const next = serviceDate(); return next === current ? current : next }), 60_000); const timeTimer = window.setInterval(() => setDashboardTime(serviceTime()), 60_000); return () => { window.clearInterval(dateTimer); window.clearInterval(timeTimer) } }, []);
  useEffect(() => { let active = true; if (loadedDate !== null) { const height = dashboardPageRef.current?.getBoundingClientRect().height || 0; if (height > 0) { setLoadingMinHeight(Math.ceil(height)); storeDashboardHeight(height) } } setLoading(true); setLoadError(''); const run = async () => { const next = await loadDashboardPayload(dashboardDate, employeeSafe); if (!active) return; setRoster(next.roster); setBookings(next.bookings); setReport(next.report); setMaintenanceRecords(next.maintenanceRecords); setTrainingSessions(next.trainingSessions); setEmployeeDashboardData(employeeSafe ? { staff: next.staff, dutyOptions: next.dutyOptions, bookingStatuses: next.bookingStatuses, occasionTypes: next.occasionTypes, maintenanceStatuses: next.maintenanceStatuses } : null); setLoadedDate(dashboardDate) }; void run().catch(loadFailure => { if (active) setLoadError(loadFailure instanceof Error ? loadFailure.message : 'Unable to refresh the dashboard.') }).finally(() => { if (active) setLoading(false) }); return () => { active = false } }, [dashboardDate, refreshKey, employeeSafe]);
 const dashboardStaff = employeeDashboardData?.staff || staff; const dashboardDutyOptions = employeeDashboardData?.dutyOptions || dutyOptions; const dashboardBookingStatuses = employeeDashboardData?.bookingStatuses || bookingStatuses; const dashboardOccasionTypes = employeeDashboardData?.occasionTypes || occasionTypes; const dashboardMaintenanceStatuses = employeeDashboardData?.maintenanceStatuses || maintenanceStatuses
 const duty = (value?: string | null) => dashboardDutyOptions.find(option => option.value === value); const team = buildTeamToday(dashboardStaff, roster, dashboardDutyOptions); const { working, off, leave, unassigned } = team
 const dutyPillStyle = (value?: string | null) => { const configured = duty(value)?.color; const backgroundColor = /^#[0-9a-f]{6}$/i.test(configured || '') ? configured! : '#eef2f4'; return { backgroundColor, borderColor: backgroundColor, color: readableDutyText(backgroundColor) } }
 const dashboard = buildDashboardData(report); const serviceBoard = buildHostessServiceBoard(bookings, dashboardBookingStatuses, dashboardDate)
 const maintenanceStage = (record: MaintenanceRecord) => dashboardMaintenanceStatuses.find(option => option.value === record.status)?.metadata?.maintenanceStage || 'open'
 const maintenanceFollowUp = maintenanceRecords.filter(record => maintenanceStage(record) !== 'completed').sort((left, right) => Number(right.priority === 'urgent') - Number(left.priority === 'urgent') || right.dateReported.localeCompare(left.dateReported))
 const dailyTraining = buildDailyTraining(trainingSessions, dashboardDate); const training = dailyTraining.session
 const hasCurrentData = loadedDate === dashboardDate
 useLayoutEffect(() => { if (!hasCurrentData) return; const height = dashboardPageRef.current?.getBoundingClientRect().height || 0; if (height > 0) storeDashboardHeight(height); setLoadingMinHeight(null) }, [hasCurrentData, dashboardStaff.length, roster.length, bookings.length, maintenanceRecords.length, trainingSessions.length])
 useEffect(() => { if (!hasCurrentData || !dashboardPageRef.current || typeof ResizeObserver === 'undefined') return; const observer = new ResizeObserver(entries => { const height = entries[0]?.contentRect.height || 0; if (height > 0) storeDashboardHeight(height) }); observer.observe(dashboardPageRef.current); return () => observer.disconnect() }, [hasCurrentData])
 const trainingTime = training ? `${training.startTime || training.time}${training.endTime ? ` – ${training.endTime}` : ''}` : '—'
 const trainingStatus = training ? ({ scheduled: 'Scheduled', awaiting_confirmation: 'Awaiting confirmation', completed: 'Completed', cancelled: 'Cancelled' }[training.operationalStatus || 'scheduled']) : ''
 const hour = Number(dashboardTime.slice(0, 2)); const greeting = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'
  return <div ref={dashboardPageRef} className="dashboard-page" style={!hasCurrentData && loadingMinHeight ? { minHeight: loadingMinHeight } : undefined}><section className="hero dashboard-hero"><div className="dashboard-hero-copy"><p className="eyebrow">{new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(`${dashboardDate}T00:00:00`)).toUpperCase()}</p><h2>{greeting}.</h2></div><div className="dashboard-manager"><strong>{userDisplayName.toUpperCase()}</strong><span>{employeeSafe ? 'STAFF MEMBER' : 'VENUE MANAGER'}</span></div></section>
 {loadError && <section className="panel dashboard-load-error error-state" role="alert"><div><b>Dashboard data could not be refreshed.</b><span>{loadError}</span></div><ActionButton icon="refresh" onClick={() => setRefreshKey(current => current + 1)}>Try again</ActionButton></section>}
 {loading && !hasCurrentData && <section className="panel inline-state" role="status"><p>Loading today’s dashboard…</p></section>}
 {hasCurrentData && <>
 <section className="dashboard-mobile-priority" aria-label="Dashboard priority summary">
  <article><span>Team Working</span><strong>{working.length}</strong></article>
  <article><span>Total Covers</span><strong>{dashboard.bookings.totalCovers}</strong></article>
  <article><span>Arrived</span><strong>{dashboard.serviceProgress.arrivedCovers}</strong></article>
  <article><span>Guest Occasions</span><strong>{dashboard.occasions.total}</strong></article>
 </section>
 <section className="dashboard-grid">
 <div className="dashboard-column dashboard-column-primary">
  <article className="panel dashboard-card team-card dashboard-order-team"><div className="panel-title"><div><p className="eyebrow">TEAM TODAY</p><h3>{team.totalStaff} active staff</h3></div><ActionButton compact icon="chevron-right" iconPosition="end" className="dashboard-card-action" onClick={onRoster}>View roster</ActionButton></div><div className="dashboard-metric-grid team-metrics" aria-label="Team Today summary"><div><span>Working</span><strong>{working.length}</strong></div><div><span>OFF</span><strong>{off.length}</strong></div><div><span>Leave</span><strong>{leave.length}</strong></div></div><div className="team-groups"><div className="team-duty-group"><div className="team-name-grid">{working.map(item => <span className="team-staff-pill" style={dutyPillStyle(item.entry?.dutyCode)} key={item.person.id}>{item.person.name}</span>)}{working.length === 0 && <span className="team-status-empty">None assigned</span>}</div></div><div className="team-secondary-groups"><section className="team-secondary-panel"><header><b>OFF</b><span>{off.length}</span></header><div className="team-status-list">{off.map(item => <p className="team-staff-pill team-staff-pill--status" style={dutyPillStyle(item.entry?.dutyCode)} key={item.person.id}><strong>{item.person.name}</strong><em>{dutyDisplayCode(duty(item.entry?.dutyCode)) || 'OFF'}</em></p>)}{off.length === 0 && <p className="team-status-empty">None</p>}</div></section><section className="team-secondary-panel"><header><b>ON LEAVE</b><span>{leave.length}</span></header><div className="team-status-list">{leave.map(item => <p className="team-staff-pill team-staff-pill--status" style={dutyPillStyle(item.entry?.dutyCode)} key={item.person.id}><strong>{item.person.name}</strong><em>{dutyDisplayCode(duty(item.entry?.dutyCode)) || 'LEAVE'}</em></p>)}{leave.length === 0 && <p className="team-status-empty">None</p>}</div></section></div>{unassigned.length > 0 && <div className="team-unassigned"><b>UNASSIGNED · {unassigned.length}</b><p>{unassigned.map(item => item.person.name).join(' · ')}</p></div>}</div></article>
  <article className="panel dashboard-card dashboard-order-occasions"><div className="panel-title"><div><p className="eyebrow">GUEST OCCASIONS</p><h3>{dashboard.occasions.total} occasions</h3></div><ActionButton compact icon="chevron-right" iconPosition="end" className="dashboard-card-action" onClick={onOccasions}>View occasions</ActionButton></div><div className="dashboard-badges">{dashboard.occasions.categories.map(item => <span className="dashboard-occasion-pill" style={dashboardOccasionStyle(item.key, dashboardOccasionTypes)} key={item.key}>{item.label} <b>{item.count}</b></span>)}{dashboard.occasions.categories.length === 0 && <span>None recorded</span>}</div></article>
  <article className="panel dashboard-card attention-card dashboard-order-attention"><div className="panel-title"><div><p className="eyebrow">MAINTENANCE FOLLOW-UP</p><h3>{maintenanceFollowUp.length ? `${maintenanceFollowUp.length} unresolved issue${maintenanceFollowUp.length === 1 ? '' : 's'}` : 'ALL CLEAR'}</h3></div></div>{maintenanceFollowUp.length === 0 ? <p className="dashboard-muted">No unresolved maintenance issues.</p> : <div className="maintenance-followup-list">{maintenanceFollowUp.map(record => <button type="button" className={record.priority === 'urgent' ? 'urgent' : 'normal'} key={record.id} onClick={() => onMaintenance(record.id)} aria-label={`Open maintenance issue: ${record.issue}`}><span><b>{record.issue}</b><em>{record.priority === 'urgent' ? 'Urgent' : 'Normal'}</em></span><SvgIcon name="chevron-right" size={18}/></button>)}</div>}</article>
 </div>
 <div className="dashboard-column dashboard-column-secondary">
  <article className="panel dashboard-card metric-dashboard-card dashboard-order-bookings"><div className="panel-title"><div><p className="eyebrow">BOOKINGS</p><h3>Today’s reservations</h3></div><ActionButton compact icon="chevron-right" iconPosition="end" className="dashboard-card-action" onClick={onBookings}>View bookings</ActionButton></div><div className="dashboard-metric-grid" aria-label="Booking summary"><div><span>Total Covers</span><strong>{dashboard.bookings.totalCovers}</strong></div><div><span>Adults</span><strong>{dashboard.bookings.adults}</strong></div><div><span>Kids</span><strong>{dashboard.bookings.kids}</strong></div></div></article>
  <article className="panel dashboard-card metric-dashboard-card dashboard-order-service"><div className="panel-title"><div><p className="eyebrow">SERVICE PROGRESS</p><h3>Live cover status</h3></div><ActionButton compact icon="chevron-right" iconPosition="end" className="dashboard-card-action" onClick={onBookings}>View service</ActionButton></div><div className="dashboard-metric-grid" aria-label="Service progress summary"><div><span>Covers Arrived</span><strong>{dashboard.serviceProgress.arrivedCovers}</strong></div><div><span>Remaining Covers</span><strong>{dashboard.serviceProgress.remainingCovers}</strong></div><div><span>No-show Covers</span><strong>{dashboard.serviceProgress.noShowCovers}</strong></div></div></article>
  <article className="panel dashboard-card training-dashboard-card dashboard-order-training"><div className="panel-title"><div><p className="eyebrow">DAILY TRAINING</p><h3>{training?.title || 'No upcoming sessions'}</h3></div><ActionButton compact icon="chevron-right" iconPosition="end" className="dashboard-card-action" onClick={onTraining}>View training</ActionButton></div>{training ? <><p className="dashboard-training-date">{dailyTraining.mode === 'today' ? 'TODAY' : `NEXT SESSION · ${formatDate(training.date)}`}</p><dl className="dashboard-training-details"><div><dt>Time</dt><dd>{trainingTime}</dd></div><div><dt>Facilitator</dt><dd>{training.trainer || 'Not assigned'}</dd></div><div><dt>Status</dt><dd><span className={`training-status ${training.operationalStatus || 'scheduled'}`}>{trainingStatus}</span></dd></div></dl></> : <p className="dashboard-empty">No active Training sessions are scheduled.</p>}</article>
 </div>
<article className="panel dashboard-card tonight-card dashboard-order-tonight"><div className="panel-title"><div><p className="eyebrow">TONIGHT AT A GLANCE</p><h3>Live hostess service board</h3></div></div><div className="dashboard-metric-grid hostess-state-summary" aria-label="Tonight service summary"><div><span>Upcoming</span><strong>{serviceBoard.summary.upcomingParties}</strong></div><div className="arrived"><span>Arrived</span><strong>{serviceBoard.summary.arrivedParties}</strong></div><div className="noshow"><span>No-show</span><strong>{serviceBoard.summary.noShowParties}</strong></div></div>{serviceBoard.rows.length > 0 ? <><section className="next-arrivals" aria-label={serviceBoard.next.eyebrow}><div><p className="eyebrow">{serviceBoard.next.eyebrow}</p><strong>{serviceBoard.next.label}</strong></div>{serviceBoard.next.groups.length > 0 && <div className="next-arrival-groups">{serviceBoard.next.groups.map(group => <span key={group.size}><b>{group.size} Pax</b> × {group.count}</span>)}</div>}</section><div className="tonight-scroll-shell"><div className="tonight-scroll" tabIndex={0} role="region" aria-label="Party-size service board. Scroll horizontally to view all party sizes."><table className="tonight-table" style={{ minWidth: `${112 + serviceBoard.partySizes.length * 76}px` }}><colgroup><col className="tonight-time-column" />{serviceBoard.partySizes.map(size => <col className="tonight-party-column" key={size} />)}</colgroup><thead><tr><th>Time</th>{serviceBoard.partySizes.map(size => <th key={size}>{size} pax</th>)}</tr></thead><tbody>{serviceBoard.rows.map(row => <tr key={row.time} className={row.active ? 'current-service-slot' : undefined}><td>{row.label}</td>{serviceBoard.partySizes.map(size => <td key={size}>{row.counts[size] ? <span className="tonight-count-badge">{row.counts[size]}</span> : ''}</td>)}</tr>)}</tbody></table></div></div></> : <p className="tonight-zero">{serviceBoard.zeroMessage}</p>}</article>
 </section>
 </>}</div> }
function Attendance({ configuration, onToast }: { configuration: typeof config; onToast: (message: string) => void }) {
 const [view, setView] = useState<'Daily' | 'Weekly' | 'Monthly'>('Daily'); const [date, setDate] = useState(serviceDate()); const [records, setRecords] = useState<AttendanceRecord[]>([]); const [loading, setLoading] = useState(true); const [error, setError] = useState(''); const [staffFilter, setStaffFilter] = useState('all')
 const range = (): [string, string] => view === 'Daily' ? [date, date] : view === 'Weekly' ? weekRange(date) : monthRange(date)
 const load = async () => { setLoading(true); setError(''); try { const [start, end] = range(); setRecords(await operationsApi.attendance(start, end)) } catch (loadError) { setError(loadError instanceof Error ? loadError.message : 'Unable to load attendance.') } finally { setLoading(false) } }
 useEffect(() => { void load() }, [view, date])
 const update = (staffId: string, recordDate: string, field: 'actualDuty' | 'attendanceStatus' | 'notes', value: string) => setRecords(current => current.map(record => record.staffId === staffId && record.date === recordDate ? { ...record, [field]: value } : record))
 const save = async (record: AttendanceRecord) => { try { await operationsApi.saveAttendance(record); onToast(`${record.staff.name}'s attendance saved.`); await load() } catch (saveError) { onToast(saveError instanceof Error ? saveError.message : 'Unable to save attendance.') } }
 const visible = records.filter(record => staffFilter === 'all' || record.staffId === staffFilter); const exceptions = visible.filter(record => countsAsAttendanceException(record, configuration.attendanceStatuses))
 return <>
<section className="attendance-toolbar">
<div>
<button className={view === 'Daily' ? 'view active' : 'view'} onClick={() => setView('Daily')}>Daily</button>
<button className={view === 'Weekly' ? 'view active' : 'view'} onClick={() => setView('Weekly')}>Weekly</button>
<button className={view === 'Monthly' ? 'view active' : 'view'} onClick={() => setView('Monthly')}>Monthly</button>
</div>
<input aria-label="Attendance date" type="date" value={date} onChange={event => setDate(event.target.value)} />{view === 'Monthly' && <select aria-label="Monthly staff member" value={staffFilter} onChange={event => setStaffFilter(event.target.value)}>
<option value="all">All staff</option>{Array.from(new Map(records.map(record => [record.staffId, record.staff])).values()).map(person => <option key={person.id} value={person.id}>{person.name}</option>)}</select>}</section>
<section className="attendance-summary">
<article className="panel">
<span>Scheduled records</span>
<strong>{visible.length}</strong>
</article>
<article className="panel">
<span>Actual working</span>
<strong>{visible.filter(record => configuration.dutyCodes.find(code => code.value === record.actualDuty)?.metadata?.countsAsWorking).length}</strong>
</article>
<article className="panel exception">
<span>Attendance exceptions</span>
<strong>{exceptions.length}</strong>
</article>
<div>
<p>Scheduled duty comes directly from the Duty Roster. Attendance records preserve the actual result separately.</p>
</div>
</section>{loading && <section className="panel inline-state">
<p>Loading attendance records…</p>
</section>}{error && <section className="panel inline-state error-state">
<p>{error}</p>
<button className="secondary" onClick={() => void load()}>Try again</button>
</section>}{!loading && !error && <>
<section className="panel attendance-panel">
<div className="panel-title">
<div>
<p className="eyebrow">{view.toUpperCase()} ATTENDANCE</p>
<h3>Scheduled versus actual duty</h3>
</div>
<small>Changes are saved independently from the Duty Roster.</small>
</div>
<div className="attendance-table-wrap" tabIndex={0} aria-label="Attendance records table">
<table className="attendance-table">
<thead>
<tr>{view !== 'Daily' && <th>Date</th>}<th>Team member</th>
<th>Scheduled duty</th>
<th>Actual duty</th>
<th>Attendance status</th>
<th>Notes</th>
<th>
</th>
</tr>
</thead>
<tbody>{visible.map(record => { const scheduled = configuration.dutyCodes.find(code => code.value === record.scheduledDuty); const actual = configuration.dutyCodes.find(code => code.value === record.actualDuty); const status = configuration.attendanceStatuses.find(item => item.value === record.attendanceStatus); const historical = record.staff.employmentStatus !== 'active'; return <tr key={`${record.staffId}-${record.date}`} className={status?.metadata?.countsAsException ? 'attendance-exception' : ''}>{view !== 'Daily' && <td>{formatDate(record.date)}</td>}<td>
<b>{record.staff.name}</b>
<small>{record.staff.number} · {record.staff.position}{historical ? ' · Inactive' : ''}</small>
</td>
<td>
<span className="duty-chip" style={{background:scheduled?.color}}>{record.scheduledDuty || '—'}</span>
</td>
<td>
<select disabled={historical} value={record.actualDuty || ''} onChange={event => update(record.staffId, record.date, 'actualDuty', event.target.value)}>
<option value="">Not recorded</option>{configuration.dutyCodes.filter(code => code.active || code.value === record.actualDuty).map(code => <option value={code.value} key={code.id}>{code.value} · {code.label}{code.active ? '' : ' (Inactive)'}</option>)}</select>
</td>
<td>
<select disabled={historical} value={record.attendanceStatus || ''} onChange={event => update(record.staffId, record.date, 'attendanceStatus', event.target.value)}>
<option value="">Not recorded</option>{configuration.attendanceStatuses.filter(item => item.active || item.value === record.attendanceStatus).map(item => <option value={item.value} key={item.id}>{item.label}{item.active ? '' : ' (Inactive)'}</option>)}</select>{status && <span className="status-dot" style={{background:status.color}}>
</span>}</td>
<td>
<input disabled={historical} value={record.notes || ''} onChange={event => update(record.staffId, record.date, 'notes', event.target.value)} placeholder="Optional note" />
</td>
<td>
<button className="link" disabled={historical} onClick={() => { update(record.staffId, record.date, 'actualDuty', record.scheduledDuty || ''); update(record.staffId, record.date, 'attendanceStatus', 'worked_as_scheduled') }}>Mark scheduled</button>
<button className="primary compact" disabled={historical || !record.attendanceStatus} onClick={() => void save(record)}>Save</button>
</td>
</tr>})}</tbody>
</table>
</div>
</section>
<section className="panel exceptions">
<p className="eyebrow">ATTENDANCE EXCEPTIONS</p>
<h3>{exceptions.length ? `${exceptions.length} item${exceptions.length === 1 ? '' : 's'} require attention` : 'No attendance exceptions'}</h3>{exceptions.map(item => <div className="alert" key={`${item.staffId}-${item.date}`}>
<b>Exception</b>
<span>{item.staff.name}: {item.attendanceStatus?.replaceAll('_', ' ') || 'Different duty'}</span>
</div>)}</section>
</>}</>
}
function DutyRosterPage({ staff, dutyOptions, positions, onToast, onDirtyChange, onSaveDutyCode, onReorderDutyCodes, onRemoveDutyCode, readOnly = false }: { staff: Staff[]; dutyOptions: ConfigOption[]; positions: ConfigOption[]; onToast: (message: string) => void; onDirtyChange: (dirty: boolean) => void; onSaveDutyCode: (option: ConfigOption) => Promise<void>; onReorderDutyCodes: (orderedIds: string[]) => Promise<void>; onRemoveDutyCode: (id: string) => Promise<void>; readOnly?: boolean }) {
 const [section, setSection] = useState<'roster' | 'duty-codes'>('roster')
 const [rosterDirty, setRosterDirty] = useState(false)
 const handleRosterDirty = useCallback((dirty: boolean) => { setRosterDirty(dirty); onDirtyChange(dirty) }, [onDirtyChange])
 const changeSection = (next: 'roster' | 'duty-codes') => { if (next !== section && rosterDirty && !window.confirm('You have unsaved Duty Roster changes. Discard them?')) return; setSection(next) }
 return <section className="duty-roster-page">
 {!readOnly && <nav className="duty-roster-tabs" aria-label="Duty Roster sections"><button type="button" className={section === 'roster' ? 'selected' : ''} aria-pressed={section === 'roster'} onClick={() => changeSection('roster')}>Roster</button><button type="button" className={section === 'duty-codes' ? 'selected' : ''} aria-pressed={section === 'duty-codes'} onClick={() => changeSection('duty-codes')}>Duty Code Settings</button></nav>}
 {readOnly || section === 'roster' ? <Roster staff={staff} dutyOptions={dutyOptions} positions={positions} onToast={onToast} onDirtyChange={handleRosterDirty} readOnly={readOnly} /> : <DutyCodeManager options={dutyOptions} onSave={onSaveDutyCode} onReorder={onReorderDutyCodes} onRemove={onRemoveDutyCode} />}
 </section>
}
function Roster({ staff, dutyOptions, positions, onToast, onDirtyChange, readOnly = false }: { staff: Staff[]; dutyOptions: ConfigOption[]; positions: ConfigOption[]; onToast: (message: string) => void; onDirtyChange: (dirty: boolean) => void; readOnly?: boolean }) {
 const { user } = useAuth()
 const [view, setView] = useState<'Weekly' | 'Monthly'>('Weekly'); const [anchor, setAnchor] = useState(serviceDate()); const [mobileDate, setMobileDate] = useState(serviceDate()); const [roster, setRoster] = useState<RosterEntry[]>([]); const [monthStates, setMonthStates] = useState<RosterMonthState[]>([]); const [drafts, setDrafts] = useState<Record<string, string>>({}); const [loading, setLoading] = useState(true); const [saving, setSaving] = useState(false); const [lockBusy, setLockBusy] = useState(false); const savingRef = useRef(false); const [error, setError] = useState(''); const [saveError, setSaveError] = useState('')
 const [start, end] = view === 'Weekly' ? rosterWeekRange(anchor) : monthRange(anchor); const dates = useMemo(() => calendarDates(start, end), [start, end]); const today = serviceDate()
 const load = async () => { setLoading(true); setError(''); try { const [savedRoster, states] = await Promise.all([operationsApi.roster(start, end), operationsApi.rosterMonthStates(start, end)]); setRoster(savedRoster); setMonthStates(states) } catch (loadError) { setError(loadError instanceof Error ? loadError.message : 'Unable to load the duty roster.') } finally { setLoading(false) } }
 useEffect(() => { void load() }, [start, end])
 useEffect(() => { if (mobileDate < start || mobileDate > end) setMobileDate(start) }, [start, end, mobileDate])
 const draftCount = Object.keys(drafts).length
 useEffect(() => { onDirtyChange(!readOnly && draftCount > 0); return () => onDirtyChange(false) }, [draftCount, onDirtyChange, readOnly])
 useEffect(() => { const warn = (event: BeforeUnloadEvent) => { if (!draftCount) return; event.preventDefault(); event.returnValue = '' }; window.addEventListener('beforeunload', warn); return () => window.removeEventListener('beforeunload', warn) }, [draftCount])
 const entryFor = (staffId: string, date: string) => roster.find(entry => entry.staffId === staffId && entry.date === date)
 const keyFor = (staffId: string, date: string) => `${staffId}|${date}`
 const selectedCode = (staffId: string, date: string) => Object.prototype.hasOwnProperty.call(drafts, keyFor(staffId, date)) ? drafts[keyFor(staffId, date)] : entryFor(staffId, date)?.dutyCode || ''
 const stateForDate = (date: string) => monthStates.find(state => state.month === date.slice(0, 7))
 const actionMonth = anchor.slice(0, 7); const actionState = monthStates.find(state => state.month === actionMonth); const actionMonthLabel = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric' }).format(new Date(`${actionMonth}-01T00:00:00`)); const canManageMonth = !readOnly && (user.isOwner || user.roleKeys.includes('outlet_manager'))
 const updateDraft = (staffId: string, date: string, dutyCode: string) => { const key = keyFor(staffId, date); const savedCode = entryFor(staffId, date)?.dutyCode || ''; setSaveError(''); setDrafts(current => { const next = { ...current }; if (dutyCode === savedCode) delete next[key]; else next[key] = dutyCode; return next }) }
 const discardDrafts = () => { setDrafts({}); setSaveError('') }
 const proceed = (action: () => void) => { if (draftCount && !window.confirm('You have unsaved Duty Roster changes. Continue and discard them?')) return; discardDrafts(); action() }
 const saveChanges = async () => { if (!draftCount || savingRef.current) return; savingRef.current = true; const changes: RosterBatchChange[] = Object.entries(drafts).map(([key, dutyCode]) => { const separator = key.lastIndexOf('|'); const staffId = key.slice(0, separator); const date = key.slice(separator + 1); return { staffId, date, dutyCode, expectedUpdatedAt: entryFor(staffId, date)?.updatedAt || null } }); setSaving(true); setSaveError(''); try { const result = await operationsApi.updateRosterBatch(changes); const saved = await operationsApi.roster(start, end); setRoster(saved); setDrafts({}); onToast(`${result.saved} Duty Roster ${result.saved === 1 ? 'change' : 'changes'} saved.`) } catch (cause) { setSaveError(cause instanceof Error ? cause.message : 'Duty Roster changes could not be saved. Your edits are still available.') } finally { savingRef.current = false; setSaving(false) } }
 const changeMonthLock = async () => { if (!actionState || !canManageMonth || lockBusy) return; if (draftCount && !window.confirm('Discard unsaved Duty Roster changes before changing the month lock?')) return; discardDrafts(); setLockBusy(true); setSaveError(''); try { const next = actionState.locked ? await operationsApi.reopenRosterMonth(actionMonth) : await operationsApi.lockRosterMonth(actionMonth); setMonthStates(current => current.map(state => state.month === next.month ? next : state)); onToast(`${actionMonthLabel} Duty Roster ${next.locked ? 'locked' : 'reopened for manager corrections'}.`) } catch (cause) { setSaveError(cause instanceof Error ? cause.message : 'The Duty Roster month status could not be changed.') } finally { setLockBusy(false) } }
 const visibleStaff = staff.filter(person => (person.assignmentEligible ?? person.employmentStatus === 'active') || roster.some(entry => entry.staffId === person.id)); const activeStaffIds = useMemo(() => new Set(staff.filter(person => person.assignmentEligible ?? person.employmentStatus === 'active').map(person => person.id)), [staff]); const dutyClassification = (dutyCode: string) => dutyOptions.find(item => item.value === dutyCode)?.metadata?.dutyClassification || 'other'; const countsAsWorking = (dutyCode: string) => Boolean(dutyOptions.find(item => item.value === dutyCode)?.metadata?.countsAsWorking); const coverage = useMemo(() => dates.map(date => { const entries = roster.filter(entry => entry.date === date && activeStaffIds.has(entry.staffId)); return { working: entries.filter(entry => countsAsWorking(entry.dutyCode)).length, off: entries.filter(entry => dutyClassification(entry.dutyCode) === 'off').length, annualLeave: entries.filter(entry => dutyClassification(entry.dutyCode) === 'annualLeave').length } }), [dates, roster, dutyOptions, activeStaffIds]); const periodLabel = formatRosterPeriod(start, end)
 const shift = (direction: -1 | 1) => proceed(() => setAnchor(current => view === 'Weekly' ? addCalendarDays(current, direction * 7) : addCalendarMonths(current, direction)))
 const shiftMobileDay = (direction: -1 | 1) => proceed(() => { const next = addCalendarDays(mobileDate, direction); setMobileDate(next); if (next < start || next > end) setAnchor(next) })
 const exportPdf = async () => { if (draftCount) { setSaveError('Save or discard your unsaved changes before exporting. PDF export always uses the confirmed saved roster.'); return } try { const result = await shareOrDownloadRosterPdf({ view, start, end, dates, staff: visibleStaff, roster, dutyOptions }); if (result !== 'cancelled') onToast(result === 'shared' ? 'Saved Duty Roster shared.' : 'Saved Duty Roster PDF downloaded.') } catch (cause) { setSaveError(cause instanceof Error ? cause.message : 'Duty Roster PDF could not be prepared.') } }
 return <>
<header className="roster-command-header" aria-label="Duty roster period controls">
<div className="roster-command-main">
<div className="roster-command-copy"><h2>Duty Roster</h2><p>Weekly and monthly team planning</p></div>
<StaffHeaderMonthNavigation ariaLabel="Duty Roster month" className="roster-period-navigation" month={anchor.slice(0,7)} monthLabel={periodLabel} customPicker onChange={month => proceed(() => { const next=`${month}-01`; setAnchor(next); setMobileDate(next) })} onPrevious={() => shift(-1)} onNext={() => shift(1)} />
</div>
<div className="roster-view-switch roster-view-switch-standalone" role="group" aria-label="Roster view"><button type="button" className={view === 'Weekly' ? 'view active' : 'view'} aria-pressed={view === 'Weekly'} onClick={() => proceed(() => setView('Weekly'))}>Weekly</button><button type="button" className={view === 'Monthly' ? 'view active' : 'view'} aria-pressed={view === 'Monthly'} onClick={() => proceed(() => setView('Monthly'))}>Monthly</button></div>
</header>
{saveError && <div className="roster-save-feedback error-state" role="alert">{saveError}</div>}{loading && <section className="panel inline-state">
<p>Loading duty roster…</p>
</section>}{error && <section className="panel inline-state error-state">
<p>{error}</p>
<ActionButton icon="refresh" onClick={() => void load()}>Try again</ActionButton>
</section>}{!loading && !error && <section className={`panel roster-panel ${view.toLowerCase()}-view`} aria-label={`${view} duty roster`}>
<div className="roster-scroll" tabIndex={0} aria-label="Duty roster table">
<table className={`roster roster-${view.toLowerCase()}`}>
<colgroup><col className="roster-col-member"/>{dates.map(date => <col className="roster-col-date" key={date}/>)}<col className="roster-col-working"/></colgroup>
<thead>
<tr>
<th className="roster-member-header">Team member</th>{dates.map(date => { const rosterDate = new Date(`${date}T00:00:00`); return <th key={date} className={date === today ? 'today' : ''}>{view === 'Weekly' ? <div className="roster-compact-date" aria-label={new Intl.DateTimeFormat('en-GB',{weekday:'long',day:'numeric',month:'long',year:'numeric'}).format(rosterDate)}><span className="roster-compact-weekday">{new Intl.DateTimeFormat('en-GB',{weekday:'short'}).format(rosterDate).toUpperCase()}</span><span className="roster-compact-date-line"><strong className="roster-compact-day">{new Intl.DateTimeFormat('en-GB',{day:'numeric'}).format(rosterDate)}</strong><span className="roster-compact-month">{new Intl.DateTimeFormat('en-GB',{month:'short'}).format(rosterDate).toUpperCase()}</span></span></div> : <><span className="roster-weekday">{new Intl.DateTimeFormat('en-GB',{weekday:'long'}).format(rosterDate)}</span><small>{new Intl.DateTimeFormat('en-GB',{day:'numeric',month:'short'}).format(rosterDate)}{date === today ? ' · Today' : ''}</small></>}
</th>})}<th className="roster-working-header">Working days</th>
</tr>
</thead>
<tbody>{visibleStaff.map(person => { const rows = roster.filter(entry => entry.staffId === person.id); const inactive = !(person.assignmentEligible ?? person.employmentStatus === 'active'); return <tr key={person.id} className={inactive ? 'historical-row' : ''}>
<td className="roster-member-cell">
<b>{person.name}</b>
<small>{designationLabel(person.position, positions)} · {person.number}{inactive ? ' · Inactive' : ''}</small>
</td>{dates.map(date => { const entry = rows.find(row => row.date === date); const code = selectedCode(person.id, date); const option = dutyOptions.find(item => item.value === code); const available = dutyOptions.filter(item => item.value === entry?.dutyCode || item.active && !isLegacySickLeave(item)); const dutyTitle = option ? `${dutyDisplayCode(option)} · ${option.label}${option.metadata?.description ? ` — ${option.metadata.description}` : ''}${option.active ? '' : ' (Historical)'}` : 'Unassigned'; return <td key={date} className={`${date === today ? 'today-column ' : ''}${Object.prototype.hasOwnProperty.call(drafts, keyFor(person.id, date)) ? 'draft-cell' : ''}`.trim() || undefined}>
 {readOnly ? <DutyCodeReadOnly value={code} options={available} label={`${person.name} duty ${date}: ${dutyTitle}`} title={dutyTitle} /> : <DutyCodeSelect value={code} options={available} label={`${person.name} duty ${date}`} title={stateForDate(date)?.locked ? `${dutyTitle} — Month locked` : dutyTitle} disabled={inactive || saving || stateForDate(date)?.locked} onChange={dutyCode => updateDraft(person.id, date, dutyCode)} />}
</td>})}<td className="roster-working-days">{rows.filter(row => countsAsWorking(row.dutyCode)).length}</td>
</tr>})}</tbody>
<tfoot>
<tr>
<td>Scheduled to Work</td>{coverage.map((item,index) => <td className={dates[index] === today ? 'today-column' : undefined} key={dates[index]}>{item.working}</td>)}<td>—</td>
</tr>
<tr className="coverage-secondary">
<td>OFF</td>{coverage.map((item,index) => <td className={dates[index] === today ? 'today-column' : undefined} key={dates[index]}>{item.off}</td>)}<td>—</td>
</tr>
<tr className="coverage-secondary">
<td>Annual Leave</td>{coverage.map((item,index) => <td className={dates[index] === today ? 'today-column' : undefined} key={dates[index]}>{item.annualLeave}</td>)}<td>—</td>
</tr>
</tfoot>
</table>
</div>
<div className="mobile-roster" aria-label={`Duty roster for ${formatDate(mobileDate)}`}>
<div className="mobile-day-navigation">
<IconAction icon="chevron-left" label="Previous roster day" onClick={() => shiftMobileDay(-1)}/>
<div>
<span>{new Intl.DateTimeFormat('en-GB',{weekday:'long'}).format(new Date(`${mobileDate}T00:00:00`))}</span>
<strong>{formatDate(mobileDate)}</strong>
</div>
<IconAction icon="chevron-right" label="Next roster day" onClick={() => shiftMobileDay(1)}/>
</div>
<div className="mobile-roster-list">{visibleStaff.map(person => { const entry = roster.find(item => item.staffId === person.id && item.date === mobileDate); const code = selectedCode(person.id, mobileDate); const option = dutyOptions.find(item => item.value === code); const inactive = !(person.assignmentEligible ?? person.employmentStatus === 'active'); const available = dutyOptions.filter(item => item.value === entry?.dutyCode || item.active && !isLegacySickLeave(item)); const drafted = Object.prototype.hasOwnProperty.call(drafts, keyFor(person.id, mobileDate)); return <article className={`${inactive ? 'mobile-roster-card historical-row' : 'mobile-roster-card'}${drafted ? ' draft-card' : ''}`} key={person.id}>
<div className="mobile-roster-identity">
<b>{person.name}</b>
<small>{person.number} · {designationLabel(person.position, positions)}{inactive ? ' · Inactive' : ''}</small>
</div>
 {readOnly ? <DutyCodeReadOnly value={code} options={available} label={`${person.name} duty ${mobileDate}: ${option ? `${dutyDisplayCode(option)} · ${option.label}` : 'Unassigned'}`} title={option ? `${dutyDisplayCode(option)} · ${option.label}${option.metadata?.description ? ` — ${option.metadata.description}` : ''}${option.active ? '' : ' (Historical)'}` : 'Unassigned'} mobile /> : <DutyCodeSelect value={code} options={available} label={`${person.name} duty ${mobileDate}`} title={stateForDate(mobileDate)?.locked ? 'This Duty Roster month is locked' : option ? `${dutyDisplayCode(option)} · ${option.label}${option.metadata?.description ? ` — ${option.metadata.description}` : ''}${option.active ? '' : ' (Historical)'}` : 'Select duty'} disabled={inactive || saving || stateForDate(mobileDate)?.locked} mobile onChange={dutyCode => updateDraft(person.id, mobileDate, dutyCode)} />}
</article>})}</div>
</div>
 </section>}{!loading && !error && <footer className={`roster-bottom-actions${readOnly ? ' read-only' : ''}`}><span className={draftCount ? 'unsaved-count active' : 'unsaved-count'} aria-live="polite">{readOnly ? 'Read only team schedule' : draftCount ? `${draftCount} unsaved` : actionState?.locked ? `${actionMonthLabel} locked${actionState.lockedBy ? ` · ${actionState.lockedBy}` : ''}` : actionState?.status === 'reopened' ? `${actionMonthLabel} reopened · ${actionState.reopenedBy}` : 'All changes saved'}</span><div>{canManageMonth && actionState && <ActionButton icon={actionState.locked ? 'restore' : 'lock'} className="roster-month-lock" disabled={saving || lockBusy} onClick={() => void changeMonthLock()}>{lockBusy ? 'Updating…' : actionState.locked ? 'Reopen Month' : 'Lock Month'}</ActionButton>}<ActionButton icon="download" className="roster-export" disabled={saving} onClick={() => void exportPdf()}>Export PDF</ActionButton>{!readOnly && <ActionButton variant="primary" icon="save" className="roster-save" disabled={!draftCount || saving} onClick={() => void saveChanges()}>{saving ? 'Saving…' : 'Save Changes'}</ActionButton>}</div></footer>}
</>
}
type LeavePlannerSection = 'planner' | 'history' | 'leave-types' | 'entitlement-policies' | 'employee-entitlements' | 'public-holidays'
function LeavePlannerWorkspace({ staff, configuration, onActivateDutyCode, initialView, initialStaffId, selfStaffId = null }: { staff: Staff[]; configuration: typeof config; onActivateDutyCode: (code: string) => Promise<void>; initialView?: 'planner' | 'history'; initialStaffId?: string; selfStaffId?: string | null }) {
 const [section, setSection] = useState<LeavePlannerSection>(initialView || 'planner')
 useEffect(() => { if (initialView) setSection(initialView) }, [initialView, initialStaffId])
 const tabs = selfStaffId ? [
  { id: 'planner' as const, label: 'Planner' }
 ] : [
  { id: 'planner' as const, label: 'Planner' },
  { id: 'employee-entitlements' as const, label: 'Employee Entitlements' },
  { id: 'history' as const, label: 'Leave History' },
  { id: 'leave-types' as const, label: 'Leave Types' },
  { id: 'entitlement-policies' as const, label: 'Entitlement Policies' },
  { id: 'public-holidays' as const, label: 'Public Holiday Calendar' }
 ]
 return <section className="leave-planner-workspace">
  <nav className="leave-planner-module-tabs" aria-label="Leave Planner sections">{tabs.map(tab => <button type="button" key={tab.id} className={section === tab.id ? 'active' : ''} aria-current={section === tab.id ? 'page' : undefined} onClick={() => setSection(tab.id)}>{tab.label}</button>)}</nav>
  <div className="leave-planner-module-content">
    {(section === 'planner' || section === 'history') && <LeavePlannerPanel staff={staff} dutyOptions={configuration.dutyCodes} initialStaffId={section === 'history' ? initialStaffId : undefined} view={section} hideTabs selfStaffId={selfStaffId} />}
    {!selfStaffId && section === 'leave-types' && <LeaveTypesPanel dutyCodes={configuration.dutyCodes} onActivate={onActivateDutyCode} />}
    {!selfStaffId && section === 'entitlement-policies' && <EntitlementPoliciesPanel />}
    {!selfStaffId && section === 'employee-entitlements' && <StaffEntitlementsManager />}
    {!selfStaffId && section === 'public-holidays' && <PublicHolidaySettingsManager />}
  </div>
 </section>
}
function DutyCodeManager({ options, onSave, onReorder, onRemove }: { options: ConfigOption[]; onSave: (option: ConfigOption) => Promise<void>; onReorder: (orderedIds: string[]) => Promise<void>; onRemove: (id: string) => Promise<void> }) {
 const activeFromProps = options.filter(option => option.active); const [editing, setEditing] = useState<ConfigOption | null>(null); const [error, setError] = useState(''); const [ordered, setOrdered] = useState(activeFromProps); const [draggingId, setDraggingId] = useState<string | null>(null); const [savingOrder, setSavingOrder] = useState(false); const [savingAvailability, setSavingAvailability] = useState<string | null>(null)
 const orderRef = useRef(ordered); const savingOrderRef = useRef(false); const pointer = useRef<{ id: string; pointerId: number; startX: number; startY: number; activated: boolean; timer: number } | null>(null); const modalTrigger = useRef<HTMLElement | null>(null)
 useEffect(() => { if (!draggingId && !savingOrderRef.current) { setOrdered(activeFromProps); orderRef.current = activeFromProps } }, [options])
 useEffect(() => { orderRef.current = ordered }, [ordered])
 const activeOptions = ordered
 const managedOptions = [...activeOptions, ...options.filter(option => !option.active)]
 const previewMove = (targetId: string, placement: DutyCodeDropPlacement) => { const active = draggingId || pointer.current?.id; if (!active || active === targetId) return; setOrdered(current => { const next = moveDutyCode(current, active, targetId, placement); orderRef.current = next; return next }) }
 const persist = async (next = orderRef.current) => { if (savingOrderRef.current) return; const requested = [...next]; savingOrderRef.current = true; setSavingOrder(true); setDraggingId(null); try { setError(''); await onReorder(requested.map(option => option.id)); setOrdered(requested); orderRef.current = requested } catch (moveError) { setOrdered(activeFromProps); orderRef.current = activeFromProps; setError(moveError instanceof Error ? moveError.message : 'Unable to save the new Duty Code order. The last saved order has been restored.') } finally { savingOrderRef.current = false; setSavingOrder(false) } }
 const pointerDown = (event: ReactPointerEvent<HTMLButtonElement>, id: string) => { if (savingOrderRef.current) return; event.stopPropagation(); const handle = event.currentTarget; const capture = () => { try { handle.setPointerCapture(event.pointerId) } catch { /* Synthetic accessibility tests may not own a native pointer. */ } }; const state = { id, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, activated: event.pointerType === 'mouse', timer: 0 }; pointer.current = state; if (state.activated) { event.preventDefault(); capture(); setDraggingId(id) } else state.timer = window.setTimeout(() => { state.activated = true; capture(); setDraggingId(id) }, 450) }
 const pointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => { const state = pointer.current; if (!state || state.pointerId !== event.pointerId) return; if (!state.activated && Math.hypot(event.clientX - state.startX, event.clientY - state.startY) > 8) { window.clearTimeout(state.timer); pointer.current = null; return } if (!state.activated) return; event.preventDefault(); const row = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-duty-code-id]'); if (row?.dataset.dutyCodeId) { const bounds = row.getBoundingClientRect(); previewMove(row.dataset.dutyCodeId, event.clientY < bounds.top + bounds.height / 2 ? 'before' : 'after') } }
 const pointerEnd = (event: ReactPointerEvent<HTMLButtonElement>) => { const state = pointer.current; if (!state || state.pointerId !== event.pointerId) return; window.clearTimeout(state.timer); pointer.current = null; if (state.activated) { event.preventDefault(); void persist() } }
 const pointerCancel = (event: ReactPointerEvent<HTMLButtonElement>) => { const state = pointer.current; if (!state || state.pointerId !== event.pointerId) return; window.clearTimeout(state.timer); pointer.current = null; setDraggingId(null); setOrdered(activeFromProps); orderRef.current = activeFromProps }
 const keyboardMove = (event: ReactKeyboardEvent<HTMLButtonElement>, id: string) => { if (!['ArrowUp', 'ArrowDown'].includes(event.key) || savingOrderRef.current) return; event.preventDefault(); const index = ordered.findIndex(option => option.id === id); const target = event.key === 'ArrowUp' ? index - 1 : index + 1; if (target < 0 || target >= ordered.length) return; const next = moveDutyCode(ordered, id, ordered[target].id, event.key === 'ArrowUp' ? 'before' : 'after'); setOrdered(next); orderRef.current = next; void persist(next) }
 const remove = async (option: ConfigOption) => { if (!window.confirm(`Remove ${dutyDisplayCode(option)} · ${option.label}? Historical assignments will remain available.`)) return; try { setError(''); await onRemove(option.id) } catch (removeError) { setError(removeError instanceof Error ? removeError.message : 'Unable to remove the Duty Code.') } }
 const setAvailability = async (option: ConfigOption, active: boolean) => { if (!canManageDutyCodeAvailability(option) || option.active === active || savingAvailability) return; setSavingAvailability(option.id); try { setError(''); await onSave({ ...option, active }) } catch (availabilityError) { setError(availabilityError instanceof Error ? availabilityError.message : 'Unable to update Duty Code availability.') } finally { setSavingAvailability(null) } }
 const availabilityControl = (option: ConfigOption) => canManageDutyCodeAvailability(option) ? <button type="button" className={`duty-availability-toggle ${option.active ? 'active' : 'disabled'}`} aria-pressed={option.active} disabled={savingAvailability === option.id} onClick={() => void setAvailability(option, !option.active)}><span aria-hidden="true" />{savingAvailability === option.id ? 'Saving…' : option.active ? 'Active' : 'Disabled'}</button> : <span className="duty-availability-fixed">Always enabled</span>
 const openEditor = (option: ConfigOption, trigger: HTMLElement) => { modalTrigger.current = trigger; setEditing(option) }
 const closeEditor = () => { setEditing(null); window.requestAnimationFrame(() => modalTrigger.current?.focus()) }
 return <article className="panel duty-code-manager">
 <div className="panel-title"><div><p className="eyebrow">ROSTER CONFIGURATION</p><h3>Duty Codes</h3></div><ActionButton variant="primary" icon="add" onClick={event => openEditor({ id: crypto.randomUUID(), value: '', label: '', color: '#1b6288', active: true, metadata: { displayCode: '', countsAsWorking: true, dutyClassification: 'working' } }, event.currentTarget)}>Add Duty Code</ActionButton></div>
 <div className="duty-code-table-wrap" tabIndex={0} aria-label="Duty Code configuration table"><table className="duty-code-table"><colgroup><col className="duty-code-col-reorder"/><col className="duty-code-col-code"/><col className="duty-code-col-name"/><col className="duty-code-col-color"/><col className="duty-code-col-preview"/><col className="duty-code-col-working"/><col className="duty-code-col-tip-rule"/><col className="duty-code-col-availability"/><col className="duty-code-col-actions"/></colgroup><thead><tr><th>Reorder</th><th>Code</th><th>Duty Name</th><th>Color</th><th>Preview</th><th>Counts as Working</th><th>Bill Tip Rule</th><th>Availability</th><th>Actions</th></tr></thead>
<tbody>{managedOptions.map(option => { const rule = dutyFinancialRuleView(option); return <tr className={`${draggingId === option.id ? 'is-dragging ' : ''}${option.active ? '' : 'is-disabled'}`.trim() || undefined} data-duty-code-id={option.id} key={option.id}><td><IconAction icon="grip" className="duty-drag-handle" disabled={savingOrder || !option.active} label={`Reorder ${dutyDisplayCode(option)} · ${option.label}`} title={option.active ? 'Drag to reorder; touch and hold on mobile; use Arrow Up or Arrow Down with the keyboard' : 'Enable this leave code before reordering it'} onPointerDown={event => pointerDown(event, option.id)} onPointerMove={pointerMove} onPointerUp={pointerEnd} onPointerCancel={pointerCancel} onKeyDown={event => keyboardMove(event, option.id)}/></td><td><b>{dutyDisplayCode(option)}</b>{option.metadata?.legacyCompatibility && <small>Historical compatibility</small>}</td><td className="duty-code-name">{option.label}</td><td><span className="duty-color-dot" style={{backgroundColor:option.color}} aria-label={option.color || 'No color'} /></td><td><span className="duty-code-preview" style={{backgroundColor:option.color,color:readableDutyText(option.color)}}>{dutyDisplayCode(option)}</span></td><td><StatusPill tone={option.metadata?.countsAsWorking ? 'success' : 'neutral'}>{option.metadata?.countsAsWorking ? 'Yes' : 'No'}</StatusPill></td><td><span className={typeof rule.eligible === 'boolean' ? 'duty-financial-rule configured' : 'duty-financial-rule required'}>{rule.label}</span></td><td>{availabilityControl(option)}</td><td><span className="duty-code-actions"><IconAction icon="edit" label={`Edit ${dutyDisplayCode(option)}`} onClick={event => openEditor(option, event.currentTarget)}/>{!option.metadata?.protected && <IconAction icon="trash" tone="danger" label={`Remove ${dutyDisplayCode(option)}`} onClick={() => void remove(option)}/>}</span></td></tr> })}</tbody></table></div>
 <div className="duty-code-card-list" aria-label="Duty Code configuration cards">{managedOptions.map(option => { const rule = dutyFinancialRuleView(option); return <article className={`${draggingId === option.id ? 'duty-code-card is-dragging ' : 'duty-code-card '}${option.active ? '' : 'is-disabled'}`.trim()} data-duty-code-id={option.id} key={option.id}>
 <header><IconAction icon="grip" className="duty-drag-handle" disabled={savingOrder || !option.active} label={`Reorder ${dutyDisplayCode(option)} · ${option.label}`} title={option.active ? 'Touch and hold to reorder; use Arrow Up or Arrow Down with the keyboard' : 'Enable this leave code before reordering it'} onPointerDown={event => pointerDown(event, option.id)} onPointerMove={pointerMove} onPointerUp={pointerEnd} onPointerCancel={pointerCancel} onKeyDown={event => keyboardMove(event, option.id)}/><div><b>{dutyDisplayCode(option)}</b><span>{option.label}</span></div><span className="duty-code-actions"><IconAction icon="edit" label={`Edit ${dutyDisplayCode(option)}`} onClick={event => openEditor(option, event.currentTarget)}/>{!option.metadata?.protected && <IconAction icon="trash" tone="danger" label={`Remove ${dutyDisplayCode(option)}`} onClick={() => void remove(option)}/>}</span></header>
 <div className="duty-code-card-preview"><span className="duty-color-dot" style={{backgroundColor:option.color}} aria-label={option.color || 'No color'} /><span className="duty-code-preview" style={{backgroundColor:option.color,color:readableDutyText(option.color)}}>{dutyDisplayCode(option)}</span><small>{option.color}</small></div>
 <dl><div><dt>Counts as Working</dt><dd><StatusPill tone={option.metadata?.countsAsWorking ? 'success' : 'neutral'}>{option.metadata?.countsAsWorking ? 'Yes' : 'No'}</StatusPill></dd></div><div><dt>Bill Tip Rule</dt><dd><span className={typeof rule.eligible === 'boolean' ? 'duty-financial-rule configured' : 'duty-financial-rule required'}>{rule.label}</span></dd></div><div><dt>Availability</dt><dd>{availabilityControl(option)}</dd></div></dl>
 </article> })}</div>
 {error && <p className="save-error" role="alert">{error}</p>}{editing && <DutyCodeForm option={editing} allOptions={options} onClose={closeEditor} onSave={async option => { await onSave(option); closeEditor() }} />}
 </article>
}
function DutyCodeForm({ option, allOptions, onClose, onSave }: { option: ConfigOption; allOptions: ConfigOption[]; onClose: () => void; onSave: (option: ConfigOption) => Promise<void> }) {
 const initialForm = useMemo(() => { const initial = { ...option, metadata: { ...option.metadata, displayCode: dutyDisplayCode(option) } }; const units = initial.metadata.billTipWorkedDayUnits; if (!approvedDutyFinancialRule(initial) && initial.metadata.billTipEligible === true && units !== 0 && units !== 1) initial.metadata = { ...initial.metadata, billTipEligible: undefined }; return initial }, [option]); const [form, setForm] = useState<ConfigOption>(initialForm); const [error, setError] = useState(''); const [confirmDismiss, setConfirmDismiss] = useState(false); const classification = form.metadata?.dutyClassification || 'other'; const protectedIdentity = Boolean(form.metadata?.protected); const fixedWorking = classification === 'working' || isLeaveClassification(classification); const availabilityManaged = canManageDutyCodeAvailability(form); const approvedFinancialRule = approvedDutyFinancialRule(form); const billTipEligible = approvedFinancialRule?.billTipEligible ?? form.metadata?.billTipEligible; const workedDayUnits = approvedFinancialRule?.workedDayUnits ?? form.metadata?.billTipWorkedDayUnits; const dirty = JSON.stringify(form) !== JSON.stringify(initialForm)
 const requestDismiss = useCallback(() => { if (confirmDismiss) { setConfirmDismiss(false); return } if (dirty) { setConfirmDismiss(true); return } onClose() }, [confirmDismiss, dirty, onClose])
 const submit = async (event: FormEvent) => { event.preventDefault(); const displayCode = form.metadata?.displayCode?.trim().toUpperCase() || ''; if (!displayCode || !form.label.trim() || !classification) return setError('Display Code, Duty Name and Duty Classification are required.'); const approvedCore = coreDutyCode(displayCode); if (!protectedIdentity && approvedCore) return setError(`${approvedCore.code} · ${approvedCore.label} is a protected core Duty Code. Use Activate Duty Code in Leave & Entitlements when it is unavailable.`); if (allOptions.some(item => item.id !== form.id && dutyDisplayCode(item).toUpperCase() === displayCode)) return setError('That Display Code is already in use.'); if (!approvedFinancialRule && typeof billTipEligible !== 'boolean') return setError(`Choose whether ${displayCode} · ${form.label.trim()} is eligible for Bill Tips.`); if (!approvedFinancialRule && billTipEligible === true && workedDayUnits !== 0 && workedDayUnits !== 1) return setError(`Choose whether ${displayCode} · ${form.label.trim()} receives zero or one worked-day credit.`); try { await onSave({ ...form, label: form.label.trim(), metadata: { ...form.metadata, displayCode, dutyClassification: classification, countsAsWorking: classification === 'working' ? true : isLeaveClassification(classification) ? false : Boolean(form.metadata?.countsAsWorking), billTipEligible: approvedFinancialRule?.billTipEligible ?? billTipEligible, billTipWorkedDayUnits: approvedFinancialRule?.workedDayUnits ?? (billTipEligible === false ? 0 : workedDayUnits) } }) } catch (saveError) { setError(saveError instanceof Error ? saveError.message : 'Unable to save the Duty Code.') } }
 const modalIdentity = protectedIdentity ? <div className="duty-code-modal-identity"><StatusPill tone="gold">Protected</StatusPill><b>{dutyDisplayCode(form)}</b><span>{form.label}</span></div> : undefined
 return <><Modal title={option.value ? 'Edit Duty Code' : 'Add Duty Code'} className="duty-code-modal" wide headerContent={modalIdentity} onClose={requestDismiss} showClose={false} closeOnBackdrop closeOnEscape lockBackgroundScroll><form className="staff-form duty-code-form" onSubmit={event => void submit(event)}><div className="duty-code-form-fields">
 <label>Display Code<input required disabled={protectedIdentity} maxLength={12} value={form.metadata?.displayCode || ''} onChange={event => setForm({ ...form, metadata: { ...form.metadata, displayCode: event.target.value.toUpperCase() } })} placeholder="e.g. ON, AL, EL" /></label>
 <label>Duty Name<input required disabled={protectedIdentity} value={form.label} onChange={event => setForm({ ...form, label: event.target.value })} placeholder="Descriptive duty name" /></label>
 <label>Color<div className="duty-color-control"><input type="color" value={form.color || '#1b6288'} onChange={event => setForm({ ...form, color: event.target.value })} /><input aria-label="Color hex value" maxLength={7} value={form.color || '#1b6288'} onChange={event => setForm({ ...form, color: event.target.value })} pattern="#[0-9A-Fa-f]{6}" /></div></label>
 <label>Duty Classification<select disabled={protectedIdentity} value={classification} onChange={event => { const next = event.target.value as NonNullable<ConfigOption['metadata']>['dutyClassification']; const nextMetadata = { ...form.metadata, dutyClassification: next, countsAsWorking: next === 'working' ? true : isLeaveClassification(next) ? false : Boolean(form.metadata?.countsAsWorking) }; setForm({ ...form, active: canManageDutyCodeAvailability({ metadata: nextMetadata }) ? form.active : true, metadata: nextMetadata }) }}><option value="working">Working Duty</option>{Object.entries(LEAVE_CLASSIFICATION_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}<option value="other">Other / Special Duty</option></select></label>
 <label>Roster Availability<select disabled={!availabilityManaged} value={form.active ? 'active' : 'disabled'} onChange={event => setForm({ ...form, active: event.target.value === 'active' })}><option value="active">Enabled for new assignments</option><option value="disabled">Disabled for new assignments</option></select><small>{availabilityManaged ? 'Disabling removes this leave code only from new roster choices. Existing assignments, history, balances, reports and Bill Tip rules remain unchanged.' : form.active ? 'Working duties and OFF must remain enabled for new roster assignments.' : 'Historical code retained for existing records.'}</small></label>
 <label>Counts as Working<select disabled={fixedWorking || protectedIdentity} value={form.metadata?.countsAsWorking ? 'yes' : 'no'} onChange={event => setForm({ ...form, metadata: { ...form.metadata, countsAsWorking: event.target.value === 'yes' } })}><option value="yes">Yes</option><option value="no">No</option></select><small>{isLeaveClassification(classification) ? 'Approved leave/status classifications cannot count as working.' : classification === 'working' ? 'Working Duty always counts as working.' : 'Controls Working Days and Scheduled-to-Work totals.'}</small></label>
 <label>Bill Tip Eligibility<select disabled={Boolean(approvedFinancialRule)} value={typeof billTipEligible === 'boolean' ? billTipEligible ? 'eligible' : 'not-eligible' : ''} onChange={event => { const eligible = event.target.value === '' ? undefined : event.target.value === 'eligible'; setForm({ ...form, metadata: { ...form.metadata, billTipEligible: eligible, billTipWorkedDayUnits: eligible === false ? 0 : form.metadata?.billTipWorkedDayUnits } }) }}><option value="">Decision required</option><option value="eligible">Eligible for Bill Tips</option><option value="not-eligible">Not eligible for Bill Tips</option></select><small>{approvedFinancialRule?.explanation || 'Manager decision for Bill Tip distribution.'}</small></label>
 <label>Worked-Day Credit<select disabled={Boolean(approvedFinancialRule) || billTipEligible !== true} value={workedDayUnits === 0 || workedDayUnits === 1 ? String(workedDayUnits) : ''} onChange={event => setForm({ ...form, metadata: { ...form.metadata, billTipWorkedDayUnits: event.target.value === '' ? undefined : Number(event.target.value) } })}><option value="">Decision required</option><option value="1">1 day</option><option value="0">0 days</option></select><small>{billTipEligible === false ? 'Not eligible codes always receive zero worked-day credit.' : 'Choose how this code contributes to the monthly Bill Tip share.'}</small></label>
 {protectedIdentity && <p className="protected-config-note">Code identity and classification are protected. Managers may change roster availability for leave codes other than OFF, plus color, display order and approved financial settings.</p>}
 <div className="duty-live-preview"><span>Preview</span><b style={{backgroundColor:form.color,color:readableDutyText(form.color)}}>{form.metadata?.displayCode?.trim() || 'CODE'}</b><small>{form.label || 'Duty Name'}</small></div>
 {error && <p className="save-error" role="alert">{error}</p>}</div><div className="form-actions"><ActionButton onClick={requestDismiss}>Cancel</ActionButton><ActionButton variant="primary" icon="save" type="submit">Save Duty Code</ActionButton></div>
 </form></Modal>{confirmDismiss && <div className="modal-backdrop duty-discard-confirmation-backdrop" onPointerDown={event => { if (event.target === event.currentTarget) setConfirmDismiss(false) }}><section className="modal duty-discard-confirmation" role="dialog" aria-modal="true" aria-label="Discard unsaved Duty Code changes"><p className="eyebrow">UNSAVED DUTY CODE</p><h2>Discard changes?</h2><p className="duty-discard-copy">Your Duty Code changes have not been saved. Keep editing or discard them and close this dialog.</p><div className="form-actions"><ActionButton autoFocus onClick={() => setConfirmDismiss(false)}>Keep Editing</ActionButton><ActionButton variant="primary" icon="close" onClick={onClose}>Discard Changes</ActionButton></div></section></div>}</>
}
function ComingSoon({ page }: { page: string }) { return <section className="empty panel">
<div className="empty-icon">◇</div>
<p className="eyebrow">FOUNDATION READY</p>
<h2>{page}</h2>
<p>This module is connected to the shared navigation, design system and configuration architecture. Its workflows are the next implementation increment.</p>
<button className="primary">Plan this module</button>
</section> }
function Modal({ title, children, onClose, wide = false, className = '', headerContent, showClose = true, closeOnBackdrop = false, closeOnEscape = false, lockBackgroundScroll = false }: { title:string; children:ReactNode; onClose:()=>void; wide?: boolean; className?: string; headerContent?: ReactNode; showClose?: boolean; closeOnBackdrop?: boolean; closeOnEscape?: boolean; lockBackgroundScroll?: boolean }) {
 const previousFocus = useRef<HTMLElement | null>(null); const onCloseRef = useRef(onClose)
 useEffect(() => { onCloseRef.current = onClose }, [onClose])
 useEffect(() => { previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; const previousOverflow = document.body.style.overflow; if (lockBackgroundScroll) document.body.style.overflow = 'hidden'; const keydown = (event: KeyboardEvent) => { if (closeOnEscape && event.key === 'Escape') { event.preventDefault(); onCloseRef.current() } }; document.addEventListener('keydown', keydown); return () => { document.removeEventListener('keydown', keydown); if (lockBackgroundScroll) document.body.style.overflow = previousOverflow; previousFocus.current?.focus() } }, [closeOnEscape, lockBackgroundScroll])
 return <div className="modal-backdrop" onPointerDown={event => { if (closeOnBackdrop && event.target === event.currentTarget) onClose() }}>
<section className={`modal${wide ? ' modal-wide' : ''} ${className}`.trim()} role="dialog" aria-modal="true" aria-label={title}>
{showClose && <IconAction icon="close" className="close" label="Close dialog" onClick={onClose}/>}
<h2>{title}</h2>{headerContent}{children}</section>
</div> }
function AttendanceStatusManager({ statuses, onSave }: { statuses: ConfigOption[]; onSave: (option: ConfigOption) => Promise<void> }) { const [editing, setEditing] = useState<ConfigOption | null>(null); return <section className="panel status-manager">
<div className="panel-title">
<div>
<p className="eyebrow">ATTENDANCE CONFIGURATION</p>
<h3>Attendance statuses</h3>
</div>
<button className="primary" onClick={() => setEditing({ id: crypto.randomUUID(), value: '', label: '', color: '#1b6288', active: true, metadata: { description: '', countsAsException: false } })}>Add Attendance Status</button>
</div>{statuses.map(status => <div className="status-manager-row" key={status.id}>
<span className="preview-badge" style={{background:status.color}}>{status.label}</span>
<span>{status.value}</span>
<span>{status.metadata?.countsAsException ? 'Exception' : 'Normal'}</span>
<span className={status.active ? 'badge blue' : 'badge'}>{status.active ? 'Active' : 'Inactive'}</span>
<button className="link" onClick={() => setEditing(status)}>Edit</button>
<button className="link" onClick={() => void onSave({ ...status, active: !status.active })}>{status.active ? 'Deactivate' : 'Activate'}</button>
</div>)}{editing && <AttendanceStatusForm status={editing} onClose={() => setEditing(null)} onSave={async status => { await onSave(status); setEditing(null) }} />}</section> }
function AttendanceStatusForm({ status, onClose, onSave }: { status: ConfigOption; onClose: () => void; onSave: (status: ConfigOption) => Promise<void> }) { const [form, setForm] = useState(status); const [error, setError] = useState(''); const submit = async (event: FormEvent) => { event.preventDefault(); if (!form.value.trim() || !form.label.trim()) return setError('Status code and name are required.'); try { await onSave({ ...form, value: form.value.trim().toLowerCase().replaceAll(' ', '_') }) } catch (saveError) { setError(saveError instanceof Error ? saveError.message : 'Unable to save status.') } }; return <Modal title={status.value ? 'Edit Attendance Status' : 'Add Attendance Status'} onClose={onClose}>
<form className="staff-form" onSubmit={event => void submit(event)}>
<label>Status code<input value={form.value} onChange={event => setForm({ ...form, value: event.target.value })} />
</label>
<label>Status name<input value={form.label} onChange={event => setForm({ ...form, label: event.target.value })} />
</label>
<label>Description<input value={form.metadata?.description || ''} onChange={event => setForm({ ...form, metadata: { ...form.metadata, description: event.target.value } })} />
</label>
<label>Color<input type="color" value={form.color || '#1b6288'} onChange={event => setForm({ ...form, color: event.target.value })} />
</label>
<span className="preview-badge" style={{background:form.color}}>{form.label || 'Preview badge'}</span>
<label className="check-label">
<input type="checkbox" checked={Boolean(form.metadata?.countsAsException)} onChange={event => setForm({ ...form, metadata: { ...form.metadata, countsAsException: event.target.checked } })} /> Counts as an attendance exception</label>{error && <p className="save-error">{error}</p>}<div className="form-actions">
<button type="button" className="secondary" onClick={onClose}>Cancel</button>
<button className="primary" type="submit">Save status</button>
</div>
</form>
</Modal> }
export default App



