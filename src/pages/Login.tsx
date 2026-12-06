import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useApp } from '../context/AppContext';
import { Button } from '../components/ui/Button';
import { Input } from '../components/ui/Input';
import { authApi, permissionsApi, setupApi } from '../lib/api';
import BrandMark from '../components/BrandMark';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export default function Login({ isRegister = false }: { isRegister?: boolean }) {
  const { setActiveTenant, setCurrentUser, setPermissions } = useApp();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [storeName, setStoreName] = useState('');
  const [setupToken, setSetupToken] = useState('');
  const [offlineMode, setOfflineMode] = useState(false);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!isRegister) return undefined;
    let mounted = true;
    setupApi.status()
      .then((status) => {
        if (mounted) setOfflineMode(Boolean(status.offlineMode));
      })
      .catch(() => {
        // Online is the safe default when the public setup endpoint is unavailable.
      });
    return () => {
      mounted = false;
    };
  }, [isRegister]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (isRegister && !EMAIL_PATTERN.test(email.trim())) {
      setError('Vui lòng nhập một địa chỉ email hợp lệ.');
      return;
    }
    setSubmitting(true);

    try {
      const session = isRegister
        ? await authApi.register(fullName, email, password, storeName, offlineMode ? setupToken.trim() || undefined : undefined)
        : await authApi.login(email, password);

      authApi.saveSession(session.token);
      setActiveTenant(session.tenant);
      setCurrentUser(session.user);
      const permissionRows = await permissionsApi.list().catch(() => []);
      setPermissions(permissionRows.filter((permission: any) => permission.allowed).map((permission: any) => permission.code));
      navigate(session.tenant?.status === 'pending_setup' ? '/onboarding' : '/app/dashboard');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không thể đăng nhập. Vui lòng thử lại.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col items-center justify-start bg-slate-50 px-4 py-10 sm:py-14 relative overflow-x-hidden overflow-y-auto">
      {/* Decorative background elements */}
      <div className="absolute top-0 left-0 w-full h-full overflow-hidden -z-10 pointer-events-none">
        <div className="absolute top-[-10%] left-[-10%] w-[40%] h-[40%] rounded-full bg-sky-100/30 blur-[120px]"></div>
        <div className="absolute bottom-[-10%] right-[-10%] w-[40%] h-[40%] rounded-full bg-slate-200/50 blur-[120px]"></div>
      </div>

      <div className="w-full max-w-lg">
        <div className="text-center mb-10">
          <div className="mb-6 flex justify-center transition-transform duration-500 hover:scale-[1.02]">
            <BrandMark className="scale-125" />
          </div>
          <p className="text-slate-500 font-medium">
            {isRegister ? 'Khởi tạo hồ sơ hộ kinh doanh của bạn' : 'Quản lý gọn, an tâm kinh doanh'}
          </p>
          {isRegister && (
            <div className="mx-auto mt-5 max-w-md rounded-2xl border border-sky-100 bg-sky-50/80 px-4 py-3 text-left shadow-sm">
              <p className="text-sm font-bold text-sky-900">Dùng thử miễn phí 15 ngày</p>
              <p className="mt-1 text-xs leading-5 text-sky-700">
                Tạo tài khoản là vào thẳng màn hình bán hàng. Sau thời gian dùng thử, tính năng sẽ tạm khóa để chờ kích hoạt gói.
              </p>
            </div>
          )}
        </div>

        <div className="bg-white p-10 rounded-lg shadow-2xl shadow-sky-900/5 border border-white">
          <form onSubmit={handleLogin} className="space-y-6">
            {isRegister && (
              <>
                <div className="space-y-2">
                  <label className="text-xs font-bold text-slate-400 uppercase tracking-widest ml-1">Họ và tên</label>
                  <Input 
                    required
                    className="h-14 px-5 rounded-lg border-none bg-slate-50 shadow-inner font-semibold"
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="Ví dụ: Trần Văn Kiên" 
                  />
                </div>
                <div className="space-y-2">
                  <label className="text-xs font-bold text-slate-400 uppercase tracking-widest ml-1">Tên cửa hàng</label>
                  <Input 
                    required
                    className="h-14 px-5 rounded-lg border-none bg-slate-50 shadow-inner font-semibold"
                    value={storeName}
                    onChange={(e) => setStoreName(e.target.value)}
                    placeholder="Ví dụ: Cửa hàng Trần Đào POS" 
                  />
                </div>
              </>
            )}
            
            <div className="space-y-2">
              <label className="text-xs font-bold text-slate-400 uppercase tracking-widest ml-1">Email đăng nhập</label>
              <Input
                required
                type="email" 
                inputMode="email"
                autoComplete="email"
                pattern={EMAIL_PATTERN.source}
                className="h-14 px-5 rounded-lg border-none bg-slate-50 shadow-inner font-semibold"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="Nhập email đăng nhập" 
              />
            </div>
            <div className="space-y-2">
              <label className="text-xs font-bold text-slate-400 uppercase tracking-widest ml-1">Mật khẩu</label>
              <Input 
                required
                type="password" 
                className="h-14 px-5 rounded-lg border-none bg-slate-50 shadow-inner font-semibold"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={isRegister ? 'Tạo mật khẩu (tối thiểu 10 ký tự)' : 'Nhập mật khẩu tài khoản'}
              />
            </div>
            {isRegister && offlineMode && (
              <div className="space-y-2">
                <label className="text-xs font-bold uppercase tracking-widest text-slate-400">Mã cài đặt (nếu có)</label>
                <Input type="password" value={setupToken} onChange={(e) => setSetupToken(e.target.value)} placeholder="Chỉ cần khi đăng ký từ thiết bị trong LAN" />
              </div>
            )}
            
            {!isRegister && (
              <div className="flex items-center justify-between px-1">
                <label className="flex items-center gap-2 cursor-pointer group">
                  <input type="checkbox" className="w-4 h-4 rounded border-slate-300 text-sky-600 focus:ring-sky-500" />
                  <span className="text-sm font-medium text-slate-500 group-hover:text-slate-700 transition-colors">Ghi nhớ</span>
                </label>
                <button type="button" className="text-sm font-bold text-sky-600 hover:text-sky-700 transition-colors">Quên mật khẩu?</button>
              </div>
            )}

            <Button type="submit" className="w-full h-16 text-lg font-black uppercase tracking-widest rounded-lg bg-sky-600 hover:bg-sky-700 shadow-xl shadow-sky-900/20 active:scale-[0.98] transition-all">
              {submitting ? 'Đang xử lý...' : isRegister ? 'Tạo tài khoản ngay' : 'Đăng nhập ngay'}
            </Button>
            {error && (
              <p className="text-center text-sm font-bold text-red-500">{error}</p>
            )}
          </form>

          <div className="mt-8 pt-8 border-t border-slate-100 text-center">
            <p className="text-sm text-slate-400 font-medium">
              {isRegister ? (
                <>Đã có tài khoản? <button onClick={() => navigate('/login')} className="text-sky-600 font-bold hover:underline">Đăng nhập</button></>
              ) : (
                <>Bạn chưa có tài khoản? <button onClick={() => navigate('/register')} className="text-sky-600 font-bold hover:underline">Đăng ký ngay</button></>
              )}
            </p>
          </div>
        </div>

        <div className="mt-12 text-center">
          <div className="inline-flex items-center gap-2 px-4 py-2 bg-slate-100 rounded-full">
            <div className="w-1.5 h-1.5 rounded-full bg-sky-500 animate-pulse"></div>
            <span className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">Nền tảng online cho hộ kinh doanh</span>
          </div>
        </div>
      </div>
    </div>
  );
}
