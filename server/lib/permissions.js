'use strict';
const { fail } = require('./errors');

// Company-level permissions that an owner can grant to managers and members.
const COMPANY_PERMISSIONS = ['jobs', 'offers', 'sign', 'crews', 'finance', 'chat', 'members', 'company'];
const DEFAULT_PERMISSIONS = {
  owner: COMPANY_PERMISSIONS,
  manager: ['jobs', 'offers', 'crews', 'chat', 'finance'],
  member: ['chat'],
};
// Platform staff permissions (admin panel).
const STAFF_PERMISSIONS = ['verify', 'users', 'finance', 'disputes', 'reviews', 'settings', 'reports', 'audit', 'breaches', 'staff'];
const DEFAULT_STAFF = { admin: STAFF_PERMISSIONS, moderator: ['verify', 'disputes', 'reviews', 'reports'] };

function effectivePermissions(m) {
  if (!m) return [];
  if (m.role === 'owner') return COMPANY_PERMISSIONS;
  return m.permissions?.length ? m.permissions.filter((p) => COMPANY_PERMISSIONS.includes(p)) : DEFAULT_PERMISSIONS[m.role];
}

/** Resolves the active company from the X-Company-Id header and checks membership + permission. */
function requireCompany(req, permission) {
  if (!req.user) fail('auth.required', 401);
  const wanted = req.headers['x-company-id'];
  const m = wanted ? req.memberships.find((x) => x.company_id === wanted) : req.memberships[0];
  if (!m) fail('company.required', 403);
  if (m.company_status === 'blocked') fail('company.blocked', 403);
  const perms = effectivePermissions(m);
  if (permission && !perms.includes(permission)) fail('auth.forbidden', 403, { permission });
  return { companyId: m.company_id, role: m.role, perms, mode: m.company_mode };
}

function staffPerms(user) {
  if (!user?.platform_role) return [];
  return user.staff_permissions?.length ? user.staff_permissions.filter((p) => STAFF_PERMISSIONS.includes(p)) : DEFAULT_STAFF[user.platform_role];
}

function requireStaff(req, permission, config) {
  if (!req.user) fail('auth.required', 401);
  const perms = staffPerms(req.user);
  if (!perms.length) fail('auth.forbidden', 403);
  if (config.requireStaff2fa && (!req.user.totp_enabled || !req.session.mfa_passed)) fail('auth.staff_2fa_required', 403);
  if (permission && !perms.includes(permission)) fail('auth.forbidden', 403, { permission });
  return perms;
}

module.exports = { COMPANY_PERMISSIONS, DEFAULT_PERMISSIONS, STAFF_PERMISSIONS, DEFAULT_STAFF, effectivePermissions, requireCompany, staffPerms, requireStaff };
