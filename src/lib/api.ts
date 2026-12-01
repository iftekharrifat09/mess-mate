import { API_BASE_URL, USE_BACKEND, CONFIG, setMongoDbConnected, setBackendAvailable, isMongoDbConnected, isBackendAvailable, isHealthCheckValid, setHealthCheckInProgress, isHealthCheckInProgress } from './config';
import { toast } from '@/hooks/use-toast';

// Token management
const TOKEN_KEY = 'mess_manager_token';

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setToken(token: string): void {
  localStorage.setItem(TOKEN_KEY, token);
}

export function removeToken(): void {
  localStorage.removeItem(TOKEN_KEY);
}

// Check MongoDB connection status - with caching
let healthCheckPromise: Promise<boolean> | null = null;
let initialHealthCheckDone = false;

export async function checkMongoDbStatus(): Promise<boolean> {
  if (!USE_BACKEND) {
    setMongoDbConnected(false);
    setBackendAvailable(false);
    initialHealthCheckDone = true;
    return false;
  }

  // Return cached result if still valid
  if (isHealthCheckValid() && initialHealthCheckDone) {
    return isMongoDbConnected();
  }

  // Deduplicate concurrent health check calls
  if (healthCheckPromise) {
    return healthCheckPromise;
  }

  setHealthCheckInProgress(true);
  
  healthCheckPromise = (async () => {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 3000); // 3 second timeout for health check

      const response = await fetch(`${API_BASE_URL.replace('/api', '')}/api/health`, {
        method: 'GET',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (response.ok) {
        const data = await response.json();
        const connected = data.mongodb === 'connected';
        setMongoDbConnected(connected);
        setBackendAvailable(true);
        initialHealthCheckDone = true;
        console.log('Health check result: MongoDB', connected ? 'connected' : 'disconnected');
        return connected;
      }
      setMongoDbConnected(false);
      setBackendAvailable(false);
      initialHealthCheckDone = true;
      return false;
    } catch (error) {
      console.log('Backend health check failed - using localStorage');
      setMongoDbConnected(false);
      setBackendAvailable(false);
      initialHealthCheckDone = true;
      return false;
    } finally {
      healthCheckPromise = null;
      setHealthCheckInProgress(false);
    }
  })();

  return healthCheckPromise;
}

// Check if initial health check is done
export function isInitialHealthCheckDone(): boolean {
  return initialHealthCheckDone;
}

// Show localStorage fallback alert - debounced to avoid spam
let lastFallbackAlert = 0;
function showLocalStorageFallbackAlert() {
  const now = Date.now();
  if (now - lastFallbackAlert < 5000) return; // Only show once every 5 seconds
  lastFallbackAlert = now;
  
  toast({
    title: "MongoDB not connected",
    description: "Saving data to Local Storage",
    variant: "default",
  });
}

// API request helper with timeout
export async function apiRequest<T>(
  endpoint: string,
  options: RequestInit = {},
  timeoutMs = CONFIG.api.timeout,
): Promise<{ success: boolean; data?: T; error?: string; usingLocalStorage?: boolean }> {
  const isDescoRequest = endpoint.startsWith('/desco/');

  if (!USE_BACKEND) {
    if (isDescoRequest) {
      return { success: false, error: 'DESCO requires an available backend and is never saved in local storage.' };
    }
    return { success: false, error: 'Backend not enabled', usingLocalStorage: true };
  }

  const token = getToken();
  const headers: HeadersInit = {
    'Content-Type': 'application/json',
    ...(token && { Authorization: `Bearer ${token}` }),
    ...options.headers,
  };

  // Create AbortController for timeout
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(`${API_BASE_URL}${endpoint}`, {
      ...options,
      headers,
      signal: controller.signal,
    });

    clearTimeout(timeoutId);

    const data = await response.json();

    if (!response.ok) {
      // Check if it's a MongoDB connection issue
      if (data.mongoDbConnected === false) {
        setMongoDbConnected(false);
        if (isDescoRequest) {
          return { success: false, error: data.error || 'DESCO is unavailable until the server database reconnects.' };
        }
        showLocalStorageFallbackAlert();
        return { success: false, error: data.error, usingLocalStorage: true };
      }
      return { success: false, error: data.error || 'Request failed' };
    }

    // Update MongoDB connection status from response
    if (data.mongoDbConnected !== undefined) {
      setMongoDbConnected(data.mongoDbConnected);
    }
    setBackendAvailable(true);

    return { success: true, data };
  } catch (error: any) {
    clearTimeout(timeoutId);
    
    // Handle timeout specifically
    if (error.name === 'AbortError') {
      console.log('API request timed out:', endpoint);
      if (isDescoRequest) {
        return { success: false, error: 'DESCO request timed out. Check the saved status before retrying.' };
      }
      return { success: false, error: 'Request timed out', usingLocalStorage: true };
    }
    
    console.error('API request failed:', endpoint);
    setMongoDbConnected(false);
    setBackendAvailable(false);
    if (isDescoRequest) {
      return { success: false, error: 'The Mess Mate server on port 5000 could not be reached. Start it and confirm it is available before retrying. DESCO credentials are never stored in this browser; check the saved status first.' };
    }
    return { success: false, error: 'Network error - using local storage', usingLocalStorage: true };
  }
}

// ============================================
// AUTH API
// ============================================

export interface LoginResponse {
  success: boolean;
  user?: {
    id: string;
    name: string;
    fullName?: string;
    email: string;
    phone: string;
    role: 'manager' | 'member';
    messId: string | null;
    isApproved?: boolean;
    isActive?: boolean;
    emailVerified: boolean;
  };
  token?: string;
  error?: string;
}

export async function loginAPI(email: string, password: string): Promise<LoginResponse> {
  const result = await apiRequest<LoginResponse>('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  });

  if (result.success && result.data?.token) {
    setToken(result.data.token);
    return result.data;
  }

  if (result.usingLocalStorage) {
    return { success: false, error: 'USE_LOCAL_STORAGE' };
  }

  return { success: false, error: result.error || 'Login failed' };
}

export interface RegisterManagerData {
  name: string;
  email: string;
  password: string;
  phone?: string;
  messName: string;
}

export async function registerManagerAPI(data: RegisterManagerData): Promise<LoginResponse> {
  const result = await apiRequest<LoginResponse>('/auth/register-manager', {
    method: 'POST',
    body: JSON.stringify(data),
  });

  if (result.success && result.data?.token) {
    setToken(result.data.token);
    return result.data;
  }

  if (result.usingLocalStorage) {
    return { success: false, error: 'USE_LOCAL_STORAGE' };
  }

  return { success: false, error: result.error || 'Registration failed' };
}

export interface RegisterMemberData {
  name: string;
  email: string;
  password: string;
  phone?: string;
}

export async function registerMemberAPI(data: RegisterMemberData): Promise<LoginResponse> {
  const result = await apiRequest<LoginResponse>('/auth/register-member', {
    method: 'POST',
    body: JSON.stringify(data),
  });

  if (result.success && result.data?.token) {
    setToken(result.data.token);
    return result.data;
  }

  if (result.usingLocalStorage) {
    return { success: false, error: 'USE_LOCAL_STORAGE' };
  }

  return { success: false, error: result.error || 'Registration failed' };
}

export async function getCurrentUserAPI() {
  return apiRequest('/auth/me', { method: 'GET' });
}

export async function updateProfileAPI(data: { name?: string; phone?: string; emailNotifications?: boolean; notificationTone?: string; customToneData?: string | null; notificationSoundEnabled?: boolean; browserNotificationsEnabled?: boolean }) {
  return apiRequest('/auth/profile', {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

export async function changePasswordAPI(data: { currentPassword: string; newPassword: string }) {
  return apiRequest('/auth/change-password', {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

// ============================================
// OTP + ACCOUNT RECOVERY API
// ============================================

type NormalizedOtpType = 'VERIFY_EMAIL' | 'CHANGE_EMAIL' | 'FORGOT_PASSWORD';

function normalizeOtpType(type: string): NormalizedOtpType | string {
  const raw = String(type || '').trim();
  const upper = raw.toUpperCase();

  if (upper === 'VERIFY_EMAIL' || upper === 'CHANGE_EMAIL' || upper === 'FORGOT_PASSWORD') {
    return upper;
  }

  // Legacy values used by older frontend builds
  switch (raw) {
    case 'email-verification':
      return 'VERIFY_EMAIL';
    case 'email-change':
      return 'CHANGE_EMAIL';
    case 'password-reset':
      return 'FORGOT_PASSWORD';
  }

  // Also accept variants like EMAIL-VERIFICATION / EMAIL_VERIFICATION
  const normalized = upper.replace(/[-\s]/g, '_');
  if (normalized === 'EMAIL_VERIFICATION') return 'VERIFY_EMAIL';
  if (normalized === 'EMAIL_CHANGE') return 'CHANGE_EMAIL';
  if (normalized === 'PASSWORD_RESET') return 'FORGOT_PASSWORD';

  // Fall back to whatever caller provided (backend will validate)
  return upper;
}

export async function sendOtpAPI(type: string, email: string) {
  return apiRequest('/send-otp', {
    method: 'POST',
    body: JSON.stringify({ type: normalizeOtpType(type), email }),
  });
}

export async function verifyOtpAPI(type: string, email: string, otp: string) {
  return apiRequest('/verify-otp', {
    method: 'POST',
    body: JSON.stringify({ type: normalizeOtpType(type), email, otp }),
  });
}

export async function resetPasswordAPI(email: string, newPassword: string) {
  return apiRequest('/reset-password', {
    method: 'POST',
    body: JSON.stringify({ email, newPassword }),
  });
}

export async function checkEmailExistsAPI(email: string) {
  return apiRequest('/auth/exists?email=' + encodeURIComponent(email), { method: 'GET' });
}

export async function requestEmailChangeAPI(data: { newEmail: string; currentPassword: string }) {
  return apiRequest('/auth/change-email/request', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function confirmEmailChangeAPI(data: { newEmail: string; otp: string }) {
  return apiRequest('/auth/change-email/confirm', {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

// ============================================
// MESS API
// ============================================

export async function getMessAPI(messId?: string) {
  if (messId) {
    return apiRequest(`/mess/${messId}`, { method: 'GET' });
  }
  return apiRequest('/mess', { method: 'GET' });
}

export async function getMessByCodeAPI(code: string) {
  return apiRequest(`/mess/code/${code}`, { method: 'GET' });
}

export async function searchMessAPI(query: string) {
  return apiRequest(`/mess/search/${encodeURIComponent(query)}`, { method: 'GET' });
}

export async function updateMessAPI(data: { name?: string; messCode?: string }) {
  return apiRequest('/mess', {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

export async function getDescoSettingsAPI() {
  return apiRequest<{ accountNo: string; hasCredentials: boolean; hasSession: boolean; hasAccount: boolean }>('/desco/settings', { method: 'GET' });
}

export async function saveDescoSessionAPI(data: { loginId: string; password: string }) {
  return apiRequest<{ accountNo: string; hasCredentials: boolean; hasSession: boolean; hasAccount: boolean }>('/desco/session', {
    method: 'POST',
    body: JSON.stringify(data),
  }, 45000);
}

export async function verifyDescoAccountAPI(data: { accountNo: string }) {
  return apiRequest<{ accountNo: string; hasCredentials: boolean; hasSession: boolean; hasAccount: boolean }>('/desco/account', {
    method: 'POST',
    body: JSON.stringify(data),
  }, 45000);
}

export async function removeDescoSettingsAPI() {
  return apiRequest('/desco/settings', { method: 'DELETE' });
}

export async function getDescoDataAPI() {
  return apiRequest<{ data: import('./descoService').DescoData }>('/desco/data', { method: 'GET' }, 60000);
}

export async function deleteMessAPI() {
  return apiRequest('/mess', { method: 'DELETE' });
}

export async function getMessMembersAPI(messId?: string) {
  if (messId) {
    return apiRequest(`/mess/${messId}/members`, { method: 'GET' });
  }
  return apiRequest('/mess/members', { method: 'GET' });
}

export async function checkMessCodeAPI(code: string, excludeMessId?: string) {
  const url = excludeMessId 
    ? `/mess-code/check/${code}?excludeMessId=${excludeMessId}`
    : `/mess-code/check/${code}`;
  return apiRequest(url, { method: 'GET' });
}

export async function generateMessCodeAPI() {
  return apiRequest('/mess-code/generate', { method: 'GET' });
}

// ============================================
// USER API
// ============================================

export async function getUserByIdAPI(userId: string) {
  return apiRequest(`/users/${userId}`, { method: 'GET' });
}

export async function updateUserAPI(userId: string, data: any) {
  return apiRequest(`/users/${userId}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

export async function deleteUserAPI(userId: string) {
  return apiRequest(`/users/${userId}`, { method: 'DELETE' });
}

export async function getUsersByMessIdAPI(messId: string) {
  return apiRequest(`/mess/${messId}/users`, { method: 'GET' });
}

// ============================================
// MONTH API
// ============================================

export async function getMonthsAPI(messId?: string) {
  if (messId) {
    return apiRequest(`/months?messId=${messId}`, { method: 'GET' });
  }
  return apiRequest('/months', { method: 'GET' });
}

export async function createMonthAPI(data: { name: string; startDate?: string; messId?: string; copyCalcData?: boolean; clearMessExpenses?: boolean; year?: number; month?: number }) {
  return apiRequest('/months', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

// ============================================
// MESS SETTINGS API (Toggle Persistence)
// ============================================

export async function getMessSettingsAPI(messId: string, monthId: string) {
  return apiRequest(`/mess-settings?messId=${messId}&monthId=${monthId}`, { method: 'GET' });
}

export async function updateMessSettingsAPI(data: { messId: string; monthId: string; prevBalanceEnabled?: boolean; adjustedBalances?: Record<string, number> | null }) {
  return apiRequest('/mess-settings', { method: 'PUT', body: JSON.stringify(data) });
}

export async function updatePreviousMonthAdjustmentAPI(data: { monthId: string; enabled: boolean; adjustments: Array<{ userId: string; amount: number }> }) {
  return apiRequest('/mess-settings/previous-month-adjustment', {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

export async function getActiveMonthAPI(messId?: string) {
  if (messId) {
    return apiRequest(`/months/active?messId=${messId}`, { method: 'GET' });
  }
  return apiRequest('/months/active', { method: 'GET' });
}

export async function updateMonthAPI(monthId: string, data: any) {
  return apiRequest(`/months/${monthId}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

// ============================================
// MEAL API
// ============================================

export async function getMealsAPI(monthId: string) {
  return apiRequest(`/meals?monthId=${monthId}`, { method: 'GET' });
}

export async function createMealAPI(data: any) {
  return apiRequest('/meals', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function updateMealAPI(id: string, data: any) {
  return apiRequest(`/meals/${id}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

export async function deleteMealAPI(id: string) {
  return apiRequest(`/meals/${id}`, { method: 'DELETE' });
}

// ============================================
// DEPOSIT API
// ============================================

export async function getDepositsAPI(monthId: string) {
  return apiRequest(`/deposits?monthId=${monthId}`, { method: 'GET' });
}

export async function createDepositAPI(data: any) {
  return apiRequest('/deposits', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function updateDepositAPI(id: string, data: any) {
  return apiRequest(`/deposits/${id}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

export async function deleteDepositAPI(id: string) {
  return apiRequest(`/deposits/${id}`, { method: 'DELETE' });
}

// ============================================
// MEAL COST API
// ============================================

export async function getMealCostsAPI(monthId: string) {
  return apiRequest(`/meal-costs?monthId=${monthId}`, { method: 'GET' });
}

export async function createMealCostAPI(data: any) {
  return apiRequest('/meal-costs', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function updateMealCostAPI(id: string, data: any) {
  return apiRequest(`/meal-costs/${id}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

export async function deleteMealCostAPI(id: string) {
  return apiRequest(`/meal-costs/${id}`, { method: 'DELETE' });
}

// ============================================
// OTHER COST API
// ============================================

export async function getOtherCostsAPI(monthId: string) {
  return apiRequest(`/other-costs?monthId=${monthId}`, { method: 'GET' });
}

export async function createOtherCostAPI(data: any) {
  return apiRequest('/other-costs', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function updateOtherCostAPI(id: string, data: any) {
  return apiRequest(`/other-costs/${id}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

export async function deleteOtherCostAPI(id: string) {
  return apiRequest(`/other-costs/${id}`, { method: 'DELETE' });
}

// ============================================
// JOIN REQUEST API
// ============================================

export async function getJoinRequestsAPI(messId?: string) {
  if (messId) {
    return apiRequest(`/join-requests?messId=${messId}`, { method: 'GET' });
  }
  return apiRequest('/join-requests', { method: 'GET' });
}

export async function getUserJoinRequestsAPI() {
  return apiRequest('/join-requests/user', { method: 'GET' });
}

export async function createJoinRequestAPI(data: { messId?: string; messCode?: string }) {
  return apiRequest('/join-requests', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function approveJoinRequestAPI(id: string) {
  return apiRequest(`/join-requests/${id}/approve`, { method: 'PUT' });
}

export async function rejectJoinRequestAPI(id: string) {
  return apiRequest(`/join-requests/${id}/reject`, { method: 'PUT' });
}

export async function deleteJoinRequestAPI(id: string) {
  return apiRequest(`/join-requests/${id}`, { method: 'DELETE' });
}

// ============================================
// NOTICE API
// ============================================

export async function getNoticesAPI(messId?: string) {
  if (messId) {
    return apiRequest(`/notices?messId=${messId}`, { method: 'GET' });
  }
  return apiRequest('/notices', { method: 'GET' });
}

export async function getActiveNoticeAPI(messId?: string) {
  if (messId) {
    return apiRequest(`/notices/active?messId=${messId}`, { method: 'GET' });
  }
  return apiRequest('/notices/active', { method: 'GET' });
}

export async function createNoticeAPI(data: { title: string; content: string; messId?: string }) {
  return apiRequest('/notices', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function updateNoticeAPI(id: string, data: { title?: string; content?: string; isActive?: boolean }) {
  return apiRequest(`/notices/${id}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

export async function deleteNoticeAPI(id: string) {
  return apiRequest(`/notices/${id}`, { method: 'DELETE' });
}

// ============================================
// BAZAR DATE API
// ============================================

export async function getBazarDatesAPI(messId?: string) {
  if (messId) {
    return apiRequest(`/bazar-dates?messId=${messId}`, { method: 'GET' });
  }
  return apiRequest('/bazar-dates', { method: 'GET' });
}

export async function createBazarDateAPI(data: { userId: string; userName: string; dates: string[]; messId?: string }) {
  return apiRequest('/bazar-dates', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function updateBazarDateAPI(id: string, data: Partial<{ userId: string; userName: string; date: string }>) {
  return apiRequest(`/bazar-dates/${id}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

export async function deleteBazarDateAPI(id: string) {
  return apiRequest(`/bazar-dates/${id}`, { method: 'DELETE' });
}

// ============================================
// NOTIFICATION API
// ============================================

export async function getNotificationsAPI() {
  return apiRequest('/notifications', { method: 'GET' });
}

export async function markNotificationReadAPI(id: string) {
  return apiRequest(`/notifications/${id}/read`, { method: 'PUT' });
}

export async function markAllNotificationsReadAPI() {
  return apiRequest('/notifications/read-all', { method: 'PUT' });
}

export async function deleteNotificationAPI(id: string) {
  return apiRequest(`/notifications/${id}`, { method: 'DELETE' });
}

export async function deleteAllNotificationsAPI() {
  return apiRequest('/notifications', { method: 'DELETE' });
}

export async function createNotificationAPI(data: any) {
  return apiRequest('/notifications', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

// ============================================
// NOTE API
// ============================================

export async function getNotesAPI(messId?: string) {
  if (messId) {
    return apiRequest(`/notes?messId=${messId}`, { method: 'GET' });
  }
  return apiRequest('/notes', { method: 'GET' });
}

export async function createNoteAPI(data: { title: string; description: string; messId?: string }) {
  return apiRequest('/notes', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function updateNoteAPI(id: string, data: { title?: string; description?: string }) {
  return apiRequest(`/notes/${id}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

export async function deleteNoteAPI(id: string) {
  return apiRequest(`/notes/${id}`, { method: 'DELETE' });
}

// ============================================
// MEMBER API
// ============================================

export async function removeMemberAPI(id: string) {
  return apiRequest(`/members/${id}`, { method: 'DELETE' });
}

// Backend supports manager transfer via PUT /members/:id with { role: "manager" }
export async function makeManagerAPI(memberId: string) {
  return apiRequest(`/members/${memberId}`, {
    method: 'PUT',
    body: JSON.stringify({ role: 'manager' }),
  });
}

// ============================================
// SUMMARY/CALCULATION API
// ============================================

export async function getMonthSummaryAPI(monthId: string) {
  return apiRequest(`/summary/month/${monthId}`, { method: 'GET' });
}

export async function getMemberSummaryAPI(userId: string, monthId: string) {
  return apiRequest(`/summary/member/${userId}?monthId=${monthId}`, { method: 'GET' });
}

export async function getAllMembersSummaryAPI(monthId: string) {
  return apiRequest(`/summary/members?monthId=${monthId}`, { method: 'GET' });
}

// ============================================
// BULK MEAL NOTIFICATION API
// ============================================

export async function notifyBulkMealsAPI(data: {
  date: string;
  memberMeals: Record<string, { breakfast: number; lunch: number; dinner: number }>;
  isEditing: boolean;
}) {
  return apiRequest('/notify-bulk-meals', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

// ============================================
// MESS EXPENSE (CALCULATOR) API
// ============================================

export async function getCalcCategoriesAPI(messId: string, monthId: string) {
  return apiRequest(`/calc-categories?messId=${messId}&monthId=${monthId}`, { method: 'GET' });
}

export async function createCalcCategoryAPI(data: any) {
  return apiRequest('/calc-categories', { method: 'POST', body: JSON.stringify(data) });
}

export async function updateCalcCategoryAPI(id: string, data: any) {
  return apiRequest(`/calc-categories/${id}`, { method: 'PUT', body: JSON.stringify(data) });
}

export async function deleteCalcCategoryAPI(id: string) {
  return apiRequest(`/calc-categories/${id}`, { method: 'DELETE' });
}

export async function getCalcExceptionsAPI(params: { categoryId?: string; messId?: string; monthId?: string }) {
  const query = new URLSearchParams(params as any).toString();
  return apiRequest(`/calc-exceptions?${query}`, { method: 'GET' });
}

export async function createCalcExceptionAPI(data: any) {
  return apiRequest('/calc-exceptions', { method: 'POST', body: JSON.stringify(data) });
}

export async function deleteCalcExceptionAPI(id: string) {
  return apiRequest(`/calc-exceptions/${id}`, { method: 'DELETE' });
}

export async function getCalcPaymentsAPI(messId: string, monthId: string) {
  return apiRequest(`/calc-payments?messId=${messId}&monthId=${monthId}`, { method: 'GET' });
}

export async function createCalcPaymentAPI(data: any) {
  return apiRequest('/calc-payments', { method: 'POST', body: JSON.stringify(data) });
}

export async function updateCalcPaymentAPI(id: string, data: any) {
  return apiRequest(`/calc-payments/${id}`, { method: 'PUT', body: JSON.stringify(data) });
}

export async function deleteCalcPaymentAPI(id: string) {
  return apiRequest(`/calc-payments/${id}`, { method: 'DELETE' });
}

// Bill Payments
export async function getCalcIndividualExtrasAPI(monthId: string) {
  return apiRequest(`/calc-individual-extras?monthId=${monthId}`, { method: 'GET' });
}

export async function createCalcIndividualExtraAPI(data: { userId: string; amount: number; description: string; monthId: string; messId: string }) {
  return apiRequest(`/calc-individual-extras`, { method: 'POST', body: JSON.stringify(data) });
}

export async function updateCalcIndividualExtraAPI(id: string, data: { userId: string; amount: number; description: string }) {
  return apiRequest(`/calc-individual-extras/${id}`, { method: 'PUT', body: JSON.stringify(data) });
}

export async function deleteCalcIndividualExtraAPI(id: string) {
  return apiRequest(`/calc-individual-extras/${id}`, { method: 'DELETE' });
}

export async function getCalcBillPaymentsAPI(messId: string, monthId: string) {
  return apiRequest(`/calc-bill-payments?messId=${messId}&monthId=${monthId}`, { method: 'GET' });
}

export async function createCalcBillPaymentAPI(data: any) {
  return apiRequest('/calc-bill-payments', { method: 'POST', body: JSON.stringify(data) });
}

export async function updateCalcBillPaymentAPI(id: string, data: any) {
  return apiRequest(`/calc-bill-payments/${id}`, { method: 'PUT', body: JSON.stringify(data) });
}

export async function deleteCalcBillPaymentAPI(id: string) {
  return apiRequest(`/calc-bill-payments/${id}`, { method: 'DELETE' });
}

export async function clearCalcDataAPI(messId: string, monthId: string, mode: 'deposits' | 'all') {
  return apiRequest('/calc-clear', { method: 'POST', body: JSON.stringify({ messId, monthId, mode }) });
}

// ============================================
// CHAT API
// ============================================

export async function getChatMessagesAPI(limit?: number, before?: string) {
  const params = new URLSearchParams();
  if (limit) params.set('limit', String(limit));
  if (before) params.set('before', before);
  const q = params.toString();
  return apiRequest(`/chat/messages${q ? '?' + q : ''}`, { method: 'GET' });
}

export async function sendChatMessageAPI(message: string, activeUserIds?: string[], replyTo?: { id: string; senderName: string; message: string } | null) {
  return apiRequest('/chat/messages', {
    method: 'POST',
    body: JSON.stringify({ message, activeUserIds, replyTo }),
  });
}

export async function editChatMessageAPI(id: string, message: string) {
  return apiRequest(`/chat/messages/${id}`, {
    method: 'PUT',
    body: JSON.stringify({ message }),
  });
}

export async function deleteChatMessageAPI(id: string) {
  return apiRequest(`/chat/messages/${id}`, { method: 'DELETE' });
}

export async function reactChatMessageAPI(id: string, emoji: string) {
  return apiRequest(`/chat/messages/${id}/react`, {
    method: 'POST',
    body: JSON.stringify({ emoji }),
  });
}

export async function chatHeartbeatAPI() {
  return apiRequest('/chat/heartbeat', { method: 'POST' });
}

export async function chatTypingAPI() {
  return apiRequest('/chat/typing', { method: 'POST' });
}

export async function chatLeaveAPI() {
  return apiRequest('/chat/leave', { method: 'POST' });
}

// ============================================
// ACTIVITY LOGS
// ============================================

export async function getActivityLogsAPI(messId: string) {
  return apiRequest(`/activity-logs/${messId}`, { method: 'GET' });
}

export async function createActivityLogAPI(data: any) {
  return apiRequest('/activity-logs', { method: 'POST', body: JSON.stringify(data) });
}

export async function deleteActivityLogAPI(id: string) {
  return apiRequest(`/activity-logs/${id}`, { method: 'DELETE' });
}


export async function updateServiceStatusAPI(memberIds: string[], serviceStatus: string) {
  return apiRequest(`/members/service-status`, {
    method: 'PUT',
    body: JSON.stringify({ memberIds, serviceStatus }),
  });
}
