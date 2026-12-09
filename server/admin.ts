import express, { Request, Response, NextFunction } from 'express';
import { db, tenantRegistry } from './db';
import * as schema from './schema';
import { and, eq, sql, desc } from 'drizzle-orm';
import { v4 as uuid } from 'uuid';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { DATABASE_MODE, JWT_SECRET, MIN_PASSWORD_LENGTH, PER_TENANT_DATABASES, DEFAULT_PACKAGE_PRICE_MONTHLY, DEFAULT_TRIAL_DAYS } from './runtimeConfig';
import { ADMIN_SESSION_COOKIE, clearSessionCookie, readCookie, setSessionCookie } from './sessionCookie';

const router = express.Router();
const MONTHLY_SUBSCRIPTION_PRICE = DEFAULT_PACKAGE_PRICE_MONTHLY;
const normalizeSearchText = (value: unknown) => String(value ?? '')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .replace(/đ/g, 'd')
  .replace(/Đ/g, 'D')
  .toLowerCase()
  .trim();
const safeEmail = (value: unknown) => String(value || '').trim().toLowerCase();
const isValidPassword = (value: unknown) => typeof value === 'string' && value.length >= MIN_PASSWORD_LENGTH;
type LoginAttempt = { failures: number; firstFailureAt: number; blockedUntil: number };
const loginAttempts = new Map<string, LoginAttempt>();
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_BLOCK_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILURES = 8;
const loginAttemptKey = (req: Request, email: string) => `admin:${req.ip || 'unknown'}:${email}`;
const isLoginBlocked = (key: string) => {
  const now = Date.now();
  const entry = loginAttempts.get(key);
  if (!entry) return false;
  if (entry.blockedUntil > now) return true;
  if (entry.firstFailureAt + LOGIN_WINDOW_MS <= now) loginAttempts.delete(key);
  return false;
};
const recordLoginFailure = (key: string) => {
  const now = Date.now();
  const existing = loginAttempts.get(key);
  const entry = !existing || existing.firstFailureAt + LOGIN_WINDOW_MS <= now
    ? { failures: 1, firstFailureAt: now, blockedUntil: 0 }
    : { ...existing, failures: existing.failures + 1 };
  if (entry.failures >= LOGIN_MAX_FAILURES) entry.blockedUntil = now + LOGIN_BLOCK_MS;
  loginAttempts.set(key, entry);
};
const clearLoginFailures = (key: string) => loginAttempts.delete(key);

const redactSensitiveMeta = (value: Record<string, unknown>) => Object.fromEntries(
  Object.entries(value || {}).map(([key, entry]) => [key, /password|token|secret|credential/i.test(key) ? '[REDACTED]' : entry]),
);

const writeAuditLog = async (adminId: string, action: string, entityType: string, entityId: string, tenantId?: string, meta?: Record<string, unknown>) => {
  await db.insert(schema.auditLogs).values({
    id: uuid(),
    actorType: 'admin',
    actorId: adminId,
    action,
    entityType,
    entityId,
    tenantId: tenantId || null,
    meta: meta ? JSON.stringify(redactSensitiveMeta(meta)) : null,
    createdAt: new Date().toISOString(),
  }).run();
};

const tenantRows = async () => await db.select().from(schema.tenants).all();
const tenantDatabase = (tenantId: string) => tenantRegistry.ensureTenantDatabase(tenantId).db;
const isPermanentPackage = (pkg: any) => Boolean(pkg?.isPermanent);
const nextSubscriptionYear = (from = Date.now()) => new Date(from + 365 * 24 * 60 * 60 * 1000).toISOString();

const syncTenantPackage = async (tenant: any, pkg: any, actorId: string, activate: boolean) => {
  const now = new Date().toISOString();
  const permanent = isPermanentPackage(pkg);
  const tenantUpdates: Record<string, any> = {
    packageCode: pkg.code,
    packageName: pkg.name,
    maxUsers: Number(pkg.maxUsers),
    packagePriceMonthly: Number(pkg.priceMonthly),
    subscriptionPriceMonthly: Number(pkg.priceMonthly),
    subscriptionPlan: 'yearly',
  };
  if (activate || permanent) {
    tenantUpdates.status = 'active';
    tenantUpdates.subscriptionStatus = 'active';
    tenantUpdates.subscriptionStartAt = now;
    tenantUpdates.subscriptionEndAt = permanent ? null : nextSubscriptionYear();
  }
  await db.update(schema.tenants).set(tenantUpdates).where(eq(schema.tenants.id, tenant.id)).run();

  const existingSubscription = await db.select().from(schema.subscriptions)
    .where(eq(schema.subscriptions.tenantId, tenant.id)).get();
  if (existingSubscription) {
    const subscriptionUpdates: Record<string, any> = { priceMonthly: Number(pkg.priceMonthly) };
    if (activate || permanent) {
      Object.assign(subscriptionUpdates, {
        plan: 'yearly',
        status: 'active',
        startAt: now,
        endAt: permanent ? null : nextSubscriptionYear(),
        reviewedBy: actorId,
        reviewedAt: now,
        note: permanent ? 'Gói vĩnh viễn được cấp bởi quản trị viên.' : 'Gói được cấp bởi quản trị viên.',
      });
    }
    await db.update(schema.subscriptions).set(subscriptionUpdates).where(eq(schema.subscriptions.id, existingSubscription.id)).run();
  } else if (activate || permanent) {
    await db.insert(schema.subscriptions).values({
      id: uuid(),
      tenantId: tenant.id,
      plan: 'yearly',
      priceMonthly: Number(pkg.priceMonthly),
      status: 'active',
      note: permanent ? 'Gói vĩnh viễn được cấp bởi quản trị viên.' : 'Gói được cấp bởi quản trị viên.',
      startAt: now,
      endAt: permanent ? null : nextSubscriptionYear(),
      reviewedBy: actorId,
      reviewedAt: now,
      createdAt: now,
    }).run();
  }
};

const tenantOperationalStats = async (tenantId: string) => {
  const tenantDb = tenantDatabase(tenantId);
  const productCount = await tenantDb.select({ count: sql<number>`count(*)` }).from(schema.products).where(eq(schema.products.tenantId, tenantId)).get();
  const customerCount = await tenantDb.select({ count: sql<number>`count(*)` }).from(schema.customers).where(eq(schema.customers.tenantId, tenantId)).get();
  const invoiceCount = await tenantDb.select({ count: sql<number>`count(*)` }).from(schema.invoices).where(eq(schema.invoices.tenantId, tenantId)).get();
  const revenue = await tenantDb.select({ total: sql<number>`COALESCE(SUM(paid_amount), 0)` }).from(schema.invoices).where(eq(schema.invoices.tenantId, tenantId)).get();
  const debt = await tenantDb.select({ total: sql<number>`COALESCE(SUM(total_debt), 0)` }).from(schema.customers).where(eq(schema.customers.tenantId, tenantId)).get();
  const users = await tenantDb.select({ count: sql<number>`count(*)` }).from(schema.users).where(eq(schema.users.tenantId, tenantId)).get();
  return {
    productCount: Number(productCount?.count || 0),
    customerCount: Number(customerCount?.count || 0),
    invoiceCount: Number(invoiceCount?.count || 0),
    revenue: Number(revenue?.total || 0),
    debt: Number(debt?.total || 0),
    userCount: Number(users?.count || 0),
  };
};

// Admin Auth Middleware
const authenticateAdmin = async (req: Request, res: Response, next: NextFunction) => {
  const authHeader = req.headers.authorization;
  const token = authHeader?.startsWith('Bearer ')
    ? authHeader.slice('Bearer '.length)
    : readCookie(req, ADMIN_SESSION_COOKIE);
  if (!token) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  try {
    const decoded = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] }) as any;
    if (decoded.type !== 'admin' || !decoded.id || !decoded.sessionVersion) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    const admin = await db.select().from(schema.adminUsers).where(eq(schema.adminUsers.id, decoded.id)).get();
    if (!admin || admin.status !== 'active' || Number(decoded.sessionVersion) !== Number(admin.sessionVersion || 1)) {
      return res.status(401).json({ error: 'Phiên quản trị không còn hiệu lực' });
    }
    req.user = decoded;
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid token' });
  }
};

// ═══════════════════════════════════════════════════════════
// ADMIN AUTH
// ═══════════════════════════════════════════════════════════

// Simple admin login (in production, use JWT + bcrypt)
router.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password required' });
    }
    const attemptKey = loginAttemptKey(req, email);
    if (isLoginBlocked(attemptKey)) return res.status(429).json({ error: 'Tài khoản hoặc địa chỉ mạng tạm thời bị giới hạn đăng nhập. Vui lòng thử lại sau.' });

    const admin = await db.select().from(schema.adminUsers)
      .where(eq(schema.adminUsers.email, email))
      .get();

    if (!admin) {
      recordLoginFailure(attemptKey);
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    // Verify password
    const isMatch = await bcrypt.compare(password, admin.password);
    if (!isMatch) {
      recordLoginFailure(attemptKey);
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    if (admin.status !== 'active') {
      recordLoginFailure(attemptKey);
      return res.status(403).json({ error: 'Account is disabled' });
    }
    clearLoginFailures(attemptKey);

    // Create JWT
    const token = jwt.sign(
      { id: admin.id, email: admin.email, role: admin.role, type: 'admin', sessionVersion: admin.sessionVersion || 1 },
      JWT_SECRET,
      { expiresIn: '4h', algorithm: 'HS256' }
    );

    // Return admin info (no password)
    const { password: _, ...adminData } = admin;
    setSessionCookie(res, ADMIN_SESSION_COOKIE, token, 4 * 60 * 60);
    res.json({ admin: adminData, token });
  } catch (err) {
    console.error('POST /api/admin/login error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.post('/logout', (_req, res) => {
  clearSessionCookie(res, ADMIN_SESSION_COOKIE);
  res.json({ ok: true });
});

// Get current admin info
router.get('/me', authenticateAdmin, async (req, res) => {
  try {
    const admin = await db.select().from(schema.adminUsers)
      .where(eq(schema.adminUsers.id, req.user.id))
      .get();

    if (!admin) return res.status(401).json({ error: 'Unauthorized' });

    const { password: _, ...adminData } = admin;
    res.json(adminData);
  } catch (err) {
    console.error('GET /api/admin/me error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.use(authenticateAdmin);

const ensureAdminRole = (req: Request, res: Response, roles: Array<'super_admin' | 'admin' | 'support'>) => {
  if (!req.user || !roles.includes(req.user.role)) {
    res.status(403).json({ error: 'Bạn không có quyền quản trị cho thao tác này.' });
    return false;
  }
  return true;
};

// ═══════════════════════════════════════════════════════════
// ADMIN OVERVIEW / STATS
// ═══════════════════════════════════════════════════════════

router.get('/stats', async (req, res) => {
  try {
    if (!ensureAdminRole(req, res, ['super_admin', 'admin', 'support'])) return;
    const allTenants = await tenantRows();
    const operationalStats = await Promise.all(allTenants.map(async (tenant) => {
      try {
        return { ...(await tenantOperationalStats(tenant.id)), databaseError: false };
      } catch (error) {
        console.error(`Tenant stats unavailable for ${tenant.id}:`, error);
        return { productCount: 0, customerCount: 0, invoiceCount: 0, revenue: 0, debt: 0, userCount: 0, databaseError: true };
      }
    }));
    const totalTenants = allTenants.length;
    const activeTenants = allTenants.filter((tenant) => tenant.status === 'active').length;
    const totalUsers = operationalStats.reduce((sum, value) => sum + value.userCount, 0);
    const totalProducts = operationalStats.reduce((sum, value) => sum + value.productCount, 0);
    const totalCustomers = operationalStats.reduce((sum, value) => sum + value.customerCount, 0);
    const totalInvoices = operationalStats.reduce((sum, value) => sum + value.invoiceCount, 0);
    const pendingSubscriptions = await db.select({ count: sql<number>`count(*)` }).from(schema.subscriptions)
      .where(eq(schema.subscriptions.status, 'pending_review')).get();
    const totalRevenue = operationalStats.reduce((sum, value) => sum + value.revenue, 0);
    const totalDebt = operationalStats.reduce((sum, value) => sum + value.debt, 0);

    res.json({
      totalTenants,
      activeTenants,
      totalUsers,
      totalProducts,
      totalCustomers,
      totalInvoices,
      pendingSubscriptions: pendingSubscriptions?.count || 0,
      totalRevenue,
      totalDebt,
      databaseMode: DATABASE_MODE,
      databaseErrors: operationalStats.filter((value) => value.databaseError).length,
    });
  } catch (err) {
    console.error('GET /api/admin/stats error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.get('/packages', async (req, res) => {
  try {
    if (!ensureAdminRole(req, res, ['super_admin', 'admin', 'support'])) return;
    const allPackages = await db.select().from(schema.packages).orderBy(desc(schema.packages.createdAt)).all();
    res.json(allPackages);
  } catch (err) {
    console.error('GET /api/admin/packages error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.post('/packages', async (req, res) => {
  try {
    if (!ensureAdminRole(req, res, ['super_admin'])) return;
    const { code, name, maxUsers, priceMonthly, isPermanent, isDefault } = req.body;
    const normalizedCode = String(code || '').trim();
    const normalizedName = String(name || '').trim();
    const parsedMaxUsers = Number(maxUsers);
    const parsedPriceMonthly = Number(priceMonthly);
    if (!normalizedCode || !normalizedName || !Number.isInteger(parsedMaxUsers) || parsedMaxUsers < 1 || !Number.isFinite(parsedPriceMonthly) || parsedPriceMonthly < 0) {
      return res.status(400).json({ error: 'code, name, maxUsers hợp lệ và priceMonthly không âm là bắt buộc' });
    }
    const exists = await db.select().from(schema.packages).where(eq(schema.packages.code, normalizedCode)).get();
    if (exists) return res.status(400).json({ error: 'Package code already exists' });

    if (isDefault) {
      await db.update(schema.packages).set({ isDefault: false }).run();
    }

    const created = {
      id: uuid(),
      code: normalizedCode,
      name: normalizedName,
      maxUsers: parsedMaxUsers,
      priceMonthly: parsedPriceMonthly,
      isPermanent: Boolean(isPermanent),
      isDefault: Boolean(isDefault),
      status: 'active' as const,
      createdAt: new Date().toISOString(),
    };
    await db.insert(schema.packages).values(created).run();
    writeAuditLog(req.user.id, 'package_created', 'package', created.id, undefined, { code: created.code });
    res.status(201).json(created);
  } catch (err) {
    console.error('POST /api/admin/packages error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.patch('/packages/:id', async (req, res) => {
  try {
    if (!ensureAdminRole(req, res, ['super_admin'])) return;
    const existing = await db.select().from(schema.packages).where(eq(schema.packages.id, req.params.id)).get();
    if (!existing) return res.status(404).json({ error: 'Package not found' });

    const updates: any = {};
    for (const field of ['code', 'name', 'maxUsers', 'priceMonthly', 'isPermanent', 'isDefault', 'status']) {
      if (req.body?.[field] !== undefined) updates[field] = req.body[field];
    }
    if (updates.maxUsers !== undefined) updates.maxUsers = Number(updates.maxUsers);
    if (updates.priceMonthly !== undefined) updates.priceMonthly = Number(updates.priceMonthly);
    if (updates.code !== undefined) updates.code = String(updates.code).trim();
    if (updates.name !== undefined) updates.name = String(updates.name).trim();
    if (updates.isPermanent !== undefined) updates.isPermanent = Boolean(updates.isPermanent);
    if (updates.status === 'suspended') updates.status = 'inactive';
    if (updates.maxUsers !== undefined && (!Number.isInteger(updates.maxUsers) || updates.maxUsers < 1)) return res.status(400).json({ error: 'maxUsers không hợp lệ' });
    if (updates.priceMonthly !== undefined && (!Number.isFinite(updates.priceMonthly) || updates.priceMonthly < 0)) return res.status(400).json({ error: 'priceMonthly không hợp lệ' });
    if (updates.code && updates.code !== existing.code) {
      const duplicate = await db.select({ id: schema.packages.id }).from(schema.packages).where(eq(schema.packages.code, updates.code)).get();
      if (duplicate) return res.status(400).json({ error: 'Package code already exists' });
    }
    if (updates.isDefault === true) {
      await db.update(schema.packages).set({ isDefault: false }).run();
    }

    await db.update(schema.packages).set(updates).where(eq(schema.packages.id, req.params.id)).run();
    const nextCode = updates.code ?? existing.code;
    const nextPackage = { ...existing, ...updates, code: nextCode };
    const affectedTenants = await db.select().from(schema.tenants).where(eq(schema.tenants.packageCode, existing.code)).all();
    for (const tenant of affectedTenants) {
      const changedPermanence = isPermanentPackage(nextPackage) !== isPermanentPackage(existing);
      await syncTenantPackage(tenant, nextPackage, req.user.id, changedPermanence);
      tenantRegistry.syncTenantRecord(tenant.id);
    }
    const updated = await db.select().from(schema.packages).where(eq(schema.packages.id, req.params.id)).get();
    writeAuditLog(req.user.id, 'package_updated', 'package', req.params.id, undefined, req.body);
    res.json(updated);
  } catch (err) {
    console.error('PATCH /api/admin/packages/:id error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.delete('/packages/:id', async (req, res) => {
  try {
    if (!ensureAdminRole(req, res, ['super_admin'])) return;
    const existing = await db.select().from(schema.packages).where(eq(schema.packages.id, req.params.id)).get();
    if (!existing) return res.status(404).json({ error: 'Package not found' });
    if (existing.isDefault) return res.status(400).json({ error: 'Cannot delete default package' });

    const usingTenants = await db.select({ count: sql<number>`count(*)` }).from(schema.tenants)
      .where(eq(schema.tenants.packageCode, existing.code)).get();
    if ((usingTenants?.count || 0) > 0) {
      return res.status(400).json({ error: 'Package is assigned to tenants' });
    }

    await db.delete(schema.packages).where(eq(schema.packages.id, req.params.id)).run();
    writeAuditLog(req.user.id, 'package_deleted', 'package', req.params.id, undefined, { code: existing.code });
    res.json({ success: true });
  } catch (err) {
    console.error('DELETE /api/admin/packages/:id error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ═══════════════════════════════════════════════════════════
// TENANT MANAGEMENT
// ═══════════════════════════════════════════════════════════

// List all tenants with user counts
router.get('/tenants', async (req, res) => {
  try {
    if (!ensureAdminRole(req, res, ['super_admin', 'admin', 'support'])) return;
    const { search, status } = req.query;
    let allTenants = await db.select().from(schema.tenants)
      .orderBy(desc(schema.tenants.createdAt))
      .all();

    // Parse settings
    allTenants = allTenants.map(t => ({
      ...t,
      settings: t.settings ? JSON.parse(t.settings) : undefined,
    })) as any;

    if (search) {
      const s = normalizeSearchText(search);
      allTenants = allTenants.filter(t =>
        normalizeSearchText(t.name).includes(s) ||
        normalizeSearchText(t.id).includes(s) ||
        normalizeSearchText(t.email).includes(s) ||
        normalizeSearchText(t.phone).includes(s)
      );
    }

    if (status && status !== 'all') {
      allTenants = allTenants.filter(t => t.status === status);
    }

    // Enrich with user count per tenant
    const enriched = await Promise.all(allTenants.map(async t => {
      const tenantDb = tenantRegistry.ensureTenantDatabase(t.id).db;
      const userCount = await tenantDb.select({ count: sql<number>`count(*)` })
        .from(schema.users)
        .where(eq(schema.users.tenantId, t.id))
        .get();
      const productCount = await tenantDb.select({ count: sql<number>`count(*)` })
        .from(schema.products)
        .where(eq(schema.products.tenantId, t.id))
        .get();
      const invoiceCount = await tenantDb.select({ count: sql<number>`count(*)` })
        .from(schema.invoices)
        .where(eq(schema.invoices.tenantId, t.id))
        .get();

      return {
        ...t,
        userCount: userCount?.count || 0,
        productCount: productCount?.count || 0,
        invoiceCount: invoiceCount?.count || 0,
        databaseHealth: tenantRegistry.inspectTenantDatabase(t.id),
      };
    }));

    res.json(enriched);
  } catch (err) {
    console.error('GET /api/admin/tenants error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Get single tenant detail
router.get('/tenants/:id', async (req, res) => {
  try {
    if (!ensureAdminRole(req, res, ['super_admin', 'admin', 'support'])) return;
    const tenant = await db.select().from(schema.tenants)
      .where(eq(schema.tenants.id, req.params.id)).get();
    if (!tenant) return res.status(404).json({ error: 'Tenant not found' });

    const tenantDb = tenantRegistry.ensureTenantDatabase(req.params.id).db;
    const users = await tenantDb.select().from(schema.users)
      .where(eq(schema.users.tenantId, req.params.id)).all();
    const productCount = await tenantDb.select({ count: sql<number>`count(*)` })
      .from(schema.products)
      .where(eq(schema.products.tenantId, req.params.id)).get();
    const customerCount = await tenantDb.select({ count: sql<number>`count(*)` })
      .from(schema.customers)
      .where(eq(schema.customers.tenantId, req.params.id)).get();
    const invoiceCount = await tenantDb.select({ count: sql<number>`count(*)` })
      .from(schema.invoices)
      .where(eq(schema.invoices.tenantId, req.params.id)).get();

    res.json({
      ...tenant,
      settings: tenant.settings ? JSON.parse(tenant.settings) : undefined,
      users: users.map(({ password: _, ...user }) => user),
      productCount: productCount?.count || 0,
      customerCount: customerCount?.count || 0,
      invoiceCount: invoiceCount?.count || 0,
      databaseHealth: tenantRegistry.inspectTenantDatabase(req.params.id),
    });
  } catch (err) {
    console.error('GET /api/admin/tenants/:id error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.get('/tenants/:id/database', async (req, res) => {
  try {
    if (!ensureAdminRole(req, res, ['super_admin', 'admin', 'support'])) return;
    const tenant = await db.select({ id: schema.tenants.id }).from(schema.tenants).where(eq(schema.tenants.id, req.params.id)).get();
    if (!tenant) return res.status(404).json({ error: 'Tenant not found' });
    res.json({ mode: DATABASE_MODE, ...tenantRegistry.inspectTenantDatabase(req.params.id) });
  } catch (err) {
    console.error('GET /api/admin/tenants/:id/database error:', err);
    res.status(500).json({ error: 'Không thể kiểm tra database tenant' });
  }
});

router.post('/tenants/:id/database/provision', async (req, res) => {
  try {
    if (!ensureAdminRole(req, res, ['super_admin'])) return;
    const tenant = await db.select({ id: schema.tenants.id }).from(schema.tenants).where(eq(schema.tenants.id, req.params.id)).get();
    if (!tenant) return res.status(404).json({ error: 'Tenant not found' });
    tenantRegistry.provisionTenantDatabase(req.params.id);
    writeAuditLog(req.user.id, 'tenant_database_provisioned', 'tenant_database', req.params.id, req.params.id, { mode: DATABASE_MODE });
    res.json({ mode: DATABASE_MODE, ...tenantRegistry.inspectTenantDatabase(req.params.id) });
  } catch (err) {
    console.error('POST /api/admin/tenants/:id/database/provision error:', err);
    res.status(500).json({ error: 'Không thể khởi tạo lại database tenant' });
  }
});

// Create new tenant (with owner user)
router.post('/tenants', async (req, res) => {
  try {
    if (!ensureAdminRole(req, res, ['super_admin'])) return;
    const { tenant: tenantData, owner: ownerData } = req.body || {};
    if (!tenantData || typeof tenantData !== 'object' || Array.isArray(tenantData)) {
      return res.status(400).json({ error: 'Thông tin cửa hàng không hợp lệ.' });
    }
    if (!ownerData || typeof ownerData !== 'object' || !String(ownerData.name || '').trim() || !safeEmail(ownerData.email) || !isValidPassword(ownerData.password)) {
      return res.status(400).json({ error: `Cần thông tin owner và mật khẩu tối thiểu ${MIN_PASSWORD_LENGTH} ký tự.` });
    }
    const ownerEmail = safeEmail(ownerData.email);
    const existingOwner = await db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.email, ownerEmail)).get();
    if (existingOwner) return res.status(409).json({ error: 'Email owner đã được sử dụng.' });
    const tenantId = uuid();
    const now = new Date().toISOString();
    const requestedPackageCode = String(tenantData.packageCode || '').trim();
    const defaultPackage = await db.select().from(schema.packages).where(eq(schema.packages.isDefault, true)).get()
      || await db.select().from(schema.packages).orderBy(desc(schema.packages.createdAt)).get();
    const selectedPackage = requestedPackageCode
      ? await db.select().from(schema.packages).where(eq(schema.packages.code, requestedPackageCode)).get()
      : defaultPackage;
    if (requestedPackageCode && !selectedPackage) {
      return res.status(400).json({ error: 'Gói dịch vụ không tồn tại.' });
    }
    const selectedPackagePriceMonthly = Number(selectedPackage?.priceMonthly ?? DEFAULT_PACKAGE_PRICE_MONTHLY);
    const isPermanent = isPermanentPackage(selectedPackage);
    const isTrial = tenantData.status === 'trial' && !isPermanent;
    const trialStartAt = isTrial ? now : null;
    const trialEndAt = isTrial ? new Date(Date.now() + DEFAULT_TRIAL_DAYS * 24 * 60 * 60 * 1000).toISOString() : null;

    const tenant = {
      id: tenantId,
      name: tenantData.name,
      legalName: tenantData.legalName || null,
      address: tenantData.address || '',
      province: tenantData.province || null,
      district: tenantData.district || null,
      ward: tenantData.ward || null,
      phone: tenantData.phone || '',
      email: tenantData.email || null,
      taxInfo: tenantData.taxInfo || null,
      timezone: tenantData.timezone || 'Asia/Ho_Chi_Minh',
      currency: tenantData.currency || 'VND',
      invoicePrefix: tenantData.invoicePrefix || 'INV',
      status: isTrial ? 'trial' : 'active',
      trialStartAt,
      trialEndAt,
      subscriptionStatus: isTrial ? 'trial' as const : 'active' as const,
      subscriptionPlan: 'yearly' as const,
      subscriptionPriceMonthly: selectedPackagePriceMonthly,
      packageCode: selectedPackage?.code || 'starter_1',
      packageName: selectedPackage?.name || 'Starter 1',
      maxUsers: selectedPackage?.maxUsers || 1,
      packagePriceMonthly: selectedPackagePriceMonthly,
      subscriptionStartAt: isTrial ? null : now,
      subscriptionEndAt: isTrial || isPermanent ? null : nextSubscriptionYear(),
      settings: tenantData.settings ? JSON.stringify(tenantData.settings) : null,
      createdAt: now,
    };

    const owner = {
      id: uuid(),
      name: String(ownerData.name).trim(),
      email: ownerEmail,
      password: bcrypt.hashSync(ownerData.password, 12),
      phone: ownerData.phone ? String(ownerData.phone).trim() : null,
      role: 'owner' as const,
      tenantId,
      status: 'active' as const,
      sessionVersion: 1,
    };
    await db.transaction(async (tx) => {
      await tx.insert(schema.tenants).values(tenant).run();
      if (!isTrial) {
        await tx.insert(schema.subscriptions).values({
          id: uuid(),
          tenantId,
          plan: 'yearly',
          priceMonthly: selectedPackagePriceMonthly,
          status: 'active',
          note: 'Created directly by platform admin.',
          startAt: now,
          endAt: isPermanent ? null : nextSubscriptionYear(),
          reviewedBy: req.user.id,
          reviewedAt: now,
          createdAt: now,
        }).run();
      }
      await tx.insert(schema.users).values(owner).run();
    });

    // Provision the tenant database only after the control transaction has
    // committed, so a retry can safely resume without creating duplicates.
    await tenantRegistry.provisionTenantDatabase(tenantId);

    const created = await db.select().from(schema.tenants)
      .where(eq(schema.tenants.id, tenantId)).get();
    writeAuditLog(req.user.id, 'tenant_created', 'tenant', tenantId, tenantId, { ownerEmail });

    res.status(201).json({
      ...created,
      settings: created?.settings ? JSON.parse(created.settings) : undefined,
    });
  } catch (err) {
    console.error('POST /api/admin/tenants error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Update tenant
router.patch('/tenants/:id', async (req, res) => {
  try {
    if (!ensureAdminRole(req, res, ['super_admin'])) return;
    const existingTenant = await db.select().from(schema.tenants).where(eq(schema.tenants.id, req.params.id)).get();
    if (!existingTenant) return res.status(404).json({ error: 'Tenant not found' });
    const updates: Record<string, any> = {};
    for (const field of ['name', 'legalName', 'address', 'province', 'district', 'ward', 'phone', 'email', 'taxInfo', 'invoicePrefix', 'logoUrl', 'status', 'subscriptionStatus', 'subscriptionPlan', 'subscriptionPriceMonthly', 'subscriptionStartAt', 'subscriptionEndAt']) {
      if (req.body?.[field] !== undefined) updates[field] = req.body[field];
    }
    if (req.body?.settings !== undefined) updates.settings = req.body.settings;
    if (req.body?.packageCode !== undefined) updates.packageCode = String(req.body.packageCode).trim();
    let selectedPackage: any = null;
    if (updates.packageCode) {
      const selected = await db.select().from(schema.packages).where(eq(schema.packages.code, updates.packageCode)).get();
      if (!selected) return res.status(400).json({ error: 'Invalid packageCode' });
      selectedPackage = selected;
    }
    if (updates.logoUrl !== undefined) {
      const logoUrl = String(updates.logoUrl || '').trim();
      if (logoUrl && (!/^data:image\/(png|jpeg|webp);base64,/i.test(logoUrl) || logoUrl.length > 2_000_000)) return res.status(400).json({ error: 'Invalid logo' });
      updates.logoUrl = logoUrl || null;
    }
    if (updates.settings !== undefined) {
      if (typeof updates.settings !== 'object' || Array.isArray(updates.settings)) return res.status(400).json({ error: 'Invalid settings' });
      const serializedSettings = JSON.stringify(updates.settings);
      if (serializedSettings.length > 250_000) return res.status(400).json({ error: 'Settings too large' });
      updates.settings = serializedSettings;
    }
    if (!Object.keys(updates).length) return res.status(400).json({ error: 'No valid fields to update' });
    if (selectedPackage) {
      await syncTenantPackage(existingTenant, selectedPackage, req.user.id, true);
      delete updates.packageCode;
    }
    if (Object.keys(updates).length) {
      await db.update(schema.tenants).set(updates)
        .where(eq(schema.tenants.id, req.params.id)).run();
    }
    tenantRegistry.syncTenantRecord(req.params.id);

    const updated = await db.select().from(schema.tenants)
      .where(eq(schema.tenants.id, req.params.id)).get();
    writeAuditLog(req.user.id, 'tenant_updated', 'tenant', req.params.id, req.params.id, req.body);

    res.json({
      ...updated,
      settings: updated.settings ? JSON.parse(updated.settings) : undefined,
    });
  } catch (err) {
    console.error('PATCH /api/admin/tenants/:id error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Suspend / activate tenant
router.post('/tenants/:id/status', async (req, res) => {
  try {
    if (!ensureAdminRole(req, res, ['super_admin'])) return;
    const { status } = req.body;
    if (!['active', 'suspended', 'trial', 'onboarding', 'pending_setup'].includes(status)) {
      return res.status(400).json({ error: 'Invalid status' });
    }

    const tenant = await db.select({ id: schema.tenants.id })
      .from(schema.tenants)
      .where(eq(schema.tenants.id, req.params.id)).get();
    if (!tenant) return res.status(404).json({ error: 'Tenant not found' });
    await db.transaction(async (tx) => {
      await tx.update(schema.tenants).set({ status })
        .where(eq(schema.tenants.id, req.params.id)).run();
      await tx.update(schema.users)
        .set({ sessionVersion: sql`${schema.users.sessionVersion} + 1` })
        .where(eq(schema.users.tenantId, req.params.id)).run();
    });
    tenantRegistry.syncTenantRecord(req.params.id);

    const updated = await db.select().from(schema.tenants)
      .where(eq(schema.tenants.id, req.params.id)).get();
    writeAuditLog(req.user.id, 'tenant_status_changed', 'tenant', req.params.id, req.params.id, { status });

    res.json({
      ...updated,
      settings: updated.settings ? JSON.parse(updated.settings) : undefined,
    });
  } catch (err) {
    console.error('POST /api/admin/tenants/:id/status error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Delete tenant (and cascade data)
router.delete('/tenants/:id', async (req, res) => {
  try {
    if (!ensureAdminRole(req, res, ['super_admin'])) return;
    const tenantId = req.params.id;

    // Cascade delete in order (due to foreign keys)
    await db.delete(schema.invoiceItems).where(
      sql`invoice_id IN (SELECT id FROM invoices WHERE tenant_id = ${tenantId})`
    ).run();
    await db.delete(schema.debtLedger).where(eq(schema.debtLedger.tenantId, tenantId)).run();
    await db.delete(schema.invoices).where(eq(schema.invoices.tenantId, tenantId)).run();
    await db.delete(schema.customers).where(eq(schema.customers.tenantId, tenantId)).run();
    await db.delete(schema.products).where(eq(schema.products.tenantId, tenantId)).run();
    await db.delete(schema.categories).where(eq(schema.categories.tenantId, tenantId)).run();
    await db.delete(schema.users).where(eq(schema.users.tenantId, tenantId)).run();
    await db.delete(schema.subscriptions).where(eq(schema.subscriptions.tenantId, tenantId)).run();
    await db.delete(schema.tenants).where(eq(schema.tenants.id, tenantId)).run();
    tenantRegistry.deleteTenantDatabase(tenantId);
    writeAuditLog(req.user.id, 'tenant_deleted', 'tenant', tenantId, tenantId);

    res.json({ success: true });
  } catch (err) {
    console.error('DELETE /api/admin/tenants/:id error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ═══════════════════════════════════════════════════════════
// USER MANAGEMENT (across tenants)
// ═══════════════════════════════════════════════════════════

router.get('/users', async (req, res) => {
  try {
    if (!ensureAdminRole(req, res, ['super_admin', 'admin', 'support'])) return;
    const { tenantId, search } = req.query;
    let allUsers = await db.select().from(schema.users).all();
    const tenants = await db.select().from(schema.tenants).all() as any[];
    const tenantMap = new Map<string, any>(tenants.map((tenant) => [tenant.id, tenant]));

    if (tenantId) {
      allUsers = allUsers.filter(u => u.tenantId === tenantId);
    }
    if (search) {
      const s = normalizeSearchText(search);
      allUsers = allUsers.filter(u =>
        normalizeSearchText(u.name).includes(s) ||
        normalizeSearchText(u.email).includes(s)
      );
    }

    res.json(allUsers.map(({ password: _, ...user }) => {
      const tenant = tenantMap.get(user.tenantId);
      return {
        ...user,
        tenantName: tenant?.name || 'Unknown',
        tenantEmail: tenant?.email || null,
        tenantStatus: tenant?.status || null,
      };
    }));
  } catch (err) {
    console.error('GET /api/admin/users error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.post('/users', async (req, res) => {
  try {
    if (!ensureAdminRole(req, res, ['super_admin', 'admin'])) return;
    const allowedRoles = ['owner', 'manager', 'cashier', 'warehouse', 'accountant'] as const;
    if (!allowedRoles.includes(req.body.role)) {
      return res.status(400).json({ error: 'Invalid role. Allowed: owner, manager, cashier, warehouse, accountant' });
    }
    const tenant = await db.select().from(schema.tenants).where(eq(schema.tenants.id, req.body.tenantId)).get();
    if (!tenant) {
      return res.status(404).json({ error: 'Tenant not found' });
    }
    const tenantDb = tenantDatabase(tenant.id);
    const userCount = await tenantDb.select({ count: sql<number>`count(*)` }).from(schema.users)
      .where(eq(schema.users.tenantId, tenant.id)).get();
    if (Number(tenant.maxUsers || 0) > 0 && Number(userCount?.count || 0) >= Number(tenant.maxUsers)) {
      return res.status(409).json({ error: `Gói hiện tại giới hạn ${tenant.maxUsers} tài khoản.` });
    }
    if (!req.body.password || String(req.body.password).length < MIN_PASSWORD_LENGTH) return res.status(400).json({ error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters` });
    const user = {
      id: uuid(),
      name: String(req.body.name || '').trim(),
      email: safeEmail(req.body.email),
      phone: String(req.body.phone || '').trim(),
      role: req.body.role,
      tenantId: req.body.tenantId,
      status: 'active' as const,
      sessionVersion: 1,
      password: bcrypt.hashSync(String(req.body.password), 12),
    };
    if (!user.name || !user.email) return res.status(400).json({ error: 'Name and email are required' });
    const duplicateEmail = await db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.email, user.email)).get();
    if (duplicateEmail) return res.status(409).json({ error: 'Email đã được sử dụng.' });
    await db.insert(schema.users).values(user).run();
    tenantRegistry.syncUserToTenant(user);
    writeAuditLog(req.user.id, 'user_created', 'user', user.id, user.tenantId, { role: user.role });
    const { password: _, ...userData } = user;
    res.status(201).json(userData);
  } catch (err) {
    console.error('POST /api/admin/users error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.patch('/users/:id', async (req, res) => {
  try {
    if (!ensureAdminRole(req, res, ['super_admin', 'admin'])) return;
    if (req.body.role) {
      const allowedRoles = ['owner', 'manager', 'cashier', 'warehouse', 'accountant'] as const;
      if (!allowedRoles.includes(req.body.role)) {
        return res.status(400).json({ error: 'Invalid role. Allowed: owner, manager, cashier, warehouse, accountant' });
      }
    }
    const updates: Record<string, any> = {};
    for (const field of ['name', 'email', 'phone', 'role', 'status']) {
      if (req.body?.[field] !== undefined) updates[field] = field === 'email' ? String(req.body[field]).trim().toLowerCase() : String(req.body[field]).trim();
    }
    if (updates.email) {
      const duplicateEmail = await db.select({ id: schema.users.id }).from(schema.users)
        .where(and(eq(schema.users.email, updates.email), sql`${schema.users.id} != ${req.params.id}`)).get();
      if (duplicateEmail) return res.status(409).json({ error: 'Email đã được sử dụng.' });
    }
    if (req.body.password) {
      if (String(req.body.password).length < MIN_PASSWORD_LENGTH) return res.status(400).json({ error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters` });
      updates.password = bcrypt.hashSync(String(req.body.password), 12);
    }
    if (Object.keys(updates).length) updates.sessionVersion = sql`${schema.users.sessionVersion} + 1`;
    await db.update(schema.users).set(updates)
      .where(eq(schema.users.id, req.params.id)).run();
    const updated = await db.select().from(schema.users)
      .where(eq(schema.users.id, req.params.id)).get();
    if (!updated) return res.status(404).json({ error: 'User not found' });
    tenantRegistry.syncUserToTenant(updated);
    const { password: _, ...userData } = updated;
    writeAuditLog(req.user.id, 'user_updated', 'user', req.params.id, userData.tenantId, req.body);
    res.json(userData);
  } catch (err) {
    console.error('PATCH /api/admin/users/:id error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.delete('/users/:id', async (req, res) => {
  try {
    if (!ensureAdminRole(req, res, ['super_admin'])) return;
    const existing = await db.select().from(schema.users).where(eq(schema.users.id, req.params.id)).get();
    await db.delete(schema.users).where(eq(schema.users.id, req.params.id)).run();
    if (existing) {
      tenantRegistry.deleteUserFromTenant(existing.tenantId, existing.id);
      writeAuditLog(req.user.id, 'user_deleted', 'user', req.params.id, existing.tenantId);
    }
    res.json({ success: true });
  } catch (err) {
    console.error('DELETE /api/admin/users/:id error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ═══════════════════════════════════════════════════════════
// SUBSCRIPTION MANAGEMENT
// ═══════════════════════════════════════════════════════════

router.get('/subscriptions', async (req, res) => {
  try {
    if (!ensureAdminRole(req, res, ['super_admin', 'admin', 'support'])) return;
    const { status } = req.query;
    const [allTenants, allSubscriptions, allPackages] = await Promise.all([
      db.select().from(schema.tenants).orderBy(desc(schema.tenants.createdAt)).all(),
      db.select().from(schema.subscriptions).orderBy(desc(schema.subscriptions.createdAt)).all(),
      db.select().from(schema.packages).all(),
    ]);
    const packageByCode = new Map<string, any>(allPackages.map((pkg: any) => [pkg.code, pkg] as [string, any]));
    const subscriptionByTenant = new Map<string, any>(allSubscriptions.map((sub: any) => [sub.tenantId, sub] as [string, any]));
    const enriched = allTenants.map((tenant) => {
      const sub = subscriptionByTenant.get(tenant.id);
      const pkg = packageByCode.get(tenant.packageCode);
      const effectiveStatus = sub?.status || tenant.subscriptionStatus || (tenant.status === 'trial' ? 'trial' : tenant.status);
      return {
        ...(sub || {}),
        id: sub?.id || `tenant-${tenant.id}`,
        tenantId: tenant.id,
        tenantName: tenant.name || 'Unknown',
        tenantStatus: tenant.status || 'unknown',
        plan: sub?.plan || tenant.subscriptionPlan || 'yearly',
        priceMonthly: sub?.priceMonthly ?? tenant.packagePriceMonthly ?? DEFAULT_PACKAGE_PRICE_MONTHLY,
        status: effectiveStatus,
        startAt: sub?.startAt || tenant.subscriptionStartAt || tenant.trialStartAt || null,
        endAt: sub?.endAt !== undefined ? sub.endAt : (isPermanentPackage(pkg) ? null : (tenant.subscriptionEndAt || tenant.trialEndAt || null)),
        packageCode: tenant.packageCode,
        packageName: tenant.packageName || pkg?.name || tenant.packageCode,
        isPermanent: isPermanentPackage(pkg),
      };
    });
    const tenantIds = new Set(allTenants.map((tenant) => tenant.id));
    const orphanSubscriptions = allSubscriptions
      .filter((sub) => !tenantIds.has(sub.tenantId))
      .map((sub) => ({ ...sub, tenantName: 'Unknown', tenantStatus: 'unknown' }));
    let filtered = [...enriched, ...orphanSubscriptions];
    if (status && status !== 'all') filtered = filtered.filter((s) => s.status === status);
    // Older admin-created tenants were incorrectly stored as pending_review.
    // They are already active/trial tenants, so normalize them once and keep
    // the approval workflow only for genuinely pending subscriptions.
    const legacyAdminSubscriptions = filtered.filter((sub) => sub.status === 'pending_review' && ['active', 'trial'].includes(sub.tenantStatus) && !String(sub.id).startsWith('tenant-'));
    for (const sub of legacyAdminSubscriptions) {
      const now = new Date().toISOString();
      await db.update(schema.subscriptions).set({
        status: 'active',
        note: 'Auto-activated for an existing admin-created tenant.',
        startAt: sub.startAt || now,
        reviewedBy: req.user.id,
        reviewedAt: now,
      }).where(eq(schema.subscriptions.id, sub.id)).run();
      await db.update(schema.tenants).set({ subscriptionStatus: 'active' }).where(eq(schema.tenants.id, sub.tenantId)).run();
      writeAuditLog(req.user.id, 'subscription_auto_activated', 'subscription', sub.id, sub.tenantId, { reason: 'admin_created_tenant' });
    }
    res.json(filtered.map((sub) => legacyAdminSubscriptions.some((legacy) => legacy.id === sub.id) ? { ...sub, status: 'active', note: 'Auto-activated for an existing admin-created tenant.' } : sub));
  } catch (err) {
    console.error('GET /api/admin/subscriptions error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.post('/subscriptions/:tenantId/review', async (req, res) => {
  try {
    if (!ensureAdminRole(req, res, ['super_admin', 'admin'])) return;
    const { tenantId } = req.params;
    const { decision, note } = req.body as { decision: 'approve' | 'reject'; note?: string };
    if (!['approve', 'reject'].includes(decision)) {
      return res.status(400).json({ error: 'Invalid decision' });
    }

    const tenant = await db.select().from(schema.tenants).where(eq(schema.tenants.id, tenantId)).get();
    if (!tenant) return res.status(404).json({ error: 'Tenant not found' });

    const now = new Date().toISOString();
    const packageForTenant = await db.select().from(schema.packages).where(eq(schema.packages.code, tenant.packageCode)).get();
    const permanent = isPermanentPackage(packageForTenant);
    const nextYear = permanent ? null : nextSubscriptionYear();
    const tenantPriceMonthly = Number(tenant.packagePriceMonthly ?? DEFAULT_PACKAGE_PRICE_MONTHLY);

    let subscription = await db.select().from(schema.subscriptions)
      .where(eq(schema.subscriptions.tenantId, tenantId)).get();
    if (!subscription) {
      const newSub = {
        id: uuid(),
        tenantId,
        plan: 'yearly' as const,
        priceMonthly: tenantPriceMonthly,
        status: 'pending_review' as const,
        note: null,
        createdAt: now,
      };
      await db.insert(schema.subscriptions).values(newSub).run();
      subscription = newSub as any;
    }

    if (decision === 'approve') {
      await db.update(schema.subscriptions).set({
        status: 'active',
        note: note || 'Approved by admin',
        startAt: now,
        endAt: nextYear,
        reviewedBy: req.user.id,
        reviewedAt: now,
      }).where(eq(schema.subscriptions.id, subscription.id)).run();
      await db.update(schema.tenants).set({
        status: 'active',
        subscriptionStatus: 'active',
        subscriptionStartAt: now,
        subscriptionEndAt: nextYear,
      }).where(eq(schema.tenants.id, tenantId)).run();
    } else {
      await db.update(schema.subscriptions).set({
        status: 'cancelled',
        note: note || 'Rejected by admin',
        reviewedBy: req.user.id,
        reviewedAt: now,
      }).where(eq(schema.subscriptions.id, subscription.id)).run();
      await db.update(schema.tenants).set({
        subscriptionStatus: 'expired',
        status: 'suspended',
      }).where(eq(schema.tenants.id, tenantId)).run();
    }
    writeAuditLog(req.user.id, `subscription_${decision}`, 'subscription', subscription.id, tenantId, { note: note || null });
    const updated = await db.select().from(schema.subscriptions).where(eq(schema.subscriptions.id, subscription.id)).get();
    res.json(updated);
  } catch (err) {
    console.error('POST /api/admin/subscriptions/:tenantId/review error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.post('/subscriptions/:tenantId/renew', async (req, res) => {
  try {
    if (!ensureAdminRole(req, res, ['super_admin', 'admin'])) return;
    const { tenantId } = req.params;
    const now = new Date().toISOString();
    const tenant = await db.select().from(schema.tenants).where(eq(schema.tenants.id, tenantId)).get();
    if (!tenant) return res.status(404).json({ error: 'Tenant not found' });
    const packageForTenant = await db.select().from(schema.packages).where(eq(schema.packages.code, tenant.packageCode)).get();
    const permanent = isPermanentPackage(packageForTenant);
    const nextYear = permanent ? null : nextSubscriptionYear();
    const tenantPriceMonthly = Number(tenant.packagePriceMonthly ?? DEFAULT_PACKAGE_PRICE_MONTHLY);

    await db.update(schema.tenants).set({
      status: 'active',
      subscriptionStatus: 'active',
      subscriptionPlan: 'yearly',
      subscriptionPriceMonthly: tenantPriceMonthly,
      subscriptionStartAt: now,
      subscriptionEndAt: nextYear,
    }).where(eq(schema.tenants.id, tenantId)).run();

    let subscription = await db.select().from(schema.subscriptions).where(eq(schema.subscriptions.tenantId, tenantId)).get();
    if (!subscription) {
      const created = {
        id: uuid(),
        tenantId,
        plan: 'yearly' as const,
        priceMonthly: tenantPriceMonthly,
        status: 'active' as const,
        startAt: now,
        endAt: nextYear,
        reviewedBy: req.user.id,
        reviewedAt: now,
        note: 'Renewed by admin',
        createdAt: now,
      };
      await db.insert(schema.subscriptions).values(created).run();
      subscription = created as any;
    } else {
      await db.update(schema.subscriptions).set({
        status: 'active',
        startAt: now,
        endAt: nextYear,
        reviewedBy: req.user.id,
        reviewedAt: now,
        note: 'Renewed by admin',
      }).where(eq(schema.subscriptions.id, subscription.id)).run();
    }
    writeAuditLog(req.user.id, 'subscription_renewed', 'subscription', subscription.id, tenantId);
    res.json({ success: true });
  } catch (err) {
    console.error('POST /api/admin/subscriptions/:tenantId/renew error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ═══════════════════════════════════════════════════════════
// AUDIT LOGS
// ═══════════════════════════════════════════════════════════

router.get('/audit-logs', async (req, res) => {
  try {
    if (!ensureAdminRole(req, res, ['super_admin', 'admin', 'support'])) return;
    const { tenantId, limit = '100' } = req.query;
    const requestedTenantId = tenantId ? String(tenantId) : '';
    // In per-tenant mode tenant activity is written to the tenant database;
    // the control database contains only platform-admin activity. Returning
    // control rows alone would make the SaaS audit screen silently incomplete.
    let logs = await db.select().from(schema.auditLogs).all();
    if (PER_TENANT_DATABASES) {
      logs = logs.filter((log) => log.actorType === 'admin');
      const tenants = requestedTenantId
        ? (await tenantRows()).filter((tenant) => tenant.id === requestedTenantId)
        : await tenantRows();
      for (const tenant of tenants) {
        logs = logs.concat(await tenantDatabase(tenant.id).select().from(schema.auditLogs).all());
      }
    }
    if (requestedTenantId) logs = logs.filter((log) => log.tenantId === requestedTenantId);
    logs.sort((left, right) => String(right.createdAt).localeCompare(String(left.createdAt)));
    res.json(logs.slice(0, Math.min(500, Math.max(1, Number(limit) || 100))).map((log) => ({
      ...log,
      meta: log.meta ? JSON.parse(log.meta) : null,
    })));
  } catch (err) {
    console.error('GET /api/admin/audit-logs error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
