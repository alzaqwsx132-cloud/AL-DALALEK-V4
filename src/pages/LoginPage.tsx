import { useState } from 'react';
import { Boxes, LogIn, Eye, EyeOff, Moon, Sun } from 'lucide-react';
import { useAuth } from '@/lib/auth';
import { useTheme } from '@/lib/theme';

export default function LoginPage() {
  const { login } = useAuth();
  const { theme, toggle } = useTheme();
  const themeLabel = theme === 'light' ? 'المظهر الداكن' : 'المظهر الفاتح';
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!username.trim() || !password.trim()) {
      setError('الرجاء إدخال اسم المستخدم وكلمة المرور');
      return;
    }
    setLoading(true);
    setError('');
    const result = await login(username.trim(), password);
    if (result === 'invalid') {
      setError('اسم المستخدم أو كلمة المرور غير صحيحة، أو الحساب معطل');
    } else if (result === 'limited') {
      setError('محاولات دخول كثيرة. انتظر خمس دقائق ثم حاول مرة أخرى');
    } else if (result === 'error') {
      setError('تعذر الاتصال بالخادم. تحقق من الاتصال بالإنترنت وحاول مرة أخرى');
    }
    setLoading(false);
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-100 via-blue-50 to-slate-100 dark:from-slate-950 dark:via-slate-900 dark:to-slate-950 flex items-center justify-center p-4" dir="rtl">
      <button type="button" onClick={toggle} aria-label={themeLabel} title={themeLabel}
        className="absolute left-4 top-4 rounded-lg bg-white p-2 text-slate-700 shadow dark:bg-slate-800 dark:text-slate-200">
        {theme === 'light' ? <Moon size={20} /> : <Sun size={20} />}
      </button>
      <div className="w-full max-w-md">
        <div className="bg-white dark:bg-slate-800 rounded-2xl shadow-xl border border-gray-100 dark:border-slate-700 overflow-hidden">
          <div className="px-8 pt-8 pb-6 text-center">
            <div className="w-16 h-16 rounded-2xl bg-slate-800 dark:bg-slate-700 flex items-center justify-center mx-auto mb-4">
              <Boxes className="w-9 h-9 text-white" />
            </div>
            <h1 className="text-2xl font-bold text-gray-800 dark:text-slate-100">نظام المستودع</h1>
            <p className="text-sm text-gray-500 dark:text-slate-400 mt-1">إدارة المخزون — تسجيل الدخول</p>
          </div>

          <form onSubmit={handleSubmit} className="px-8 pb-8 space-y-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-slate-300 mb-1.5">اسم المستخدم</label>
              <input
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="admin"
                className="w-full px-3 py-2.5 border border-gray-200 dark:border-slate-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-500/30 focus:border-slate-400 text-sm bg-white dark:bg-slate-700 dark:text-slate-100"
                autoFocus
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-slate-300 mb-1.5">كلمة المرور</label>
              <div className="relative">
                <input
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full px-3 py-2.5 pl-10 border border-gray-200 dark:border-slate-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-500/30 focus:border-slate-400 text-sm bg-white dark:bg-slate-700 dark:text-slate-100"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute left-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 dark:hover:text-slate-300 p-1 dark:text-slate-300"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {error && (
              <div className="bg-red-50 dark:bg-red-900/30 border border-red-200 dark:border-red-800 rounded-lg px-4 py-2.5 text-sm text-red-700 dark:text-red-300">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full flex items-center justify-center gap-2 px-4 py-3 bg-slate-800 dark:bg-slate-700 text-white rounded-lg hover:bg-slate-900 dark:hover:bg-slate-600 transition-colors font-medium text-sm disabled:opacity-50"
            >
              <LogIn className="w-4 h-4" />
              {loading ? 'جاري الدخول...' : 'تسجيل الدخول'}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
