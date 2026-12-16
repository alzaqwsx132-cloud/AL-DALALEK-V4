import { createPortal } from 'react-dom';
import { useEffect, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';

type ModalProps = {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
  variant?: 'voucher';
};

export default function Modal({ open, onClose, title, children, footer, wide = false, variant }: ModalProps) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onCloseRef.current();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = previousOverflow;
      previousFocus?.focus();
    };
  }, [open]);

  if (!open) return null;

  const dialog = (
    <div role="dialog" aria-modal="true" aria-label={title} dir="rtl" className={`fixed inset-0 z-40 flex items-center justify-center p-2 sm:p-4 ${variant === 'voucher' ? 'voucher-v3-overlay' : ''}`}>
      <div className="absolute inset-0 bg-black/40 animate-fade-in" onClick={onClose} />
      <div className={`relative bg-white dark:bg-slate-800 text-gray-800 dark:text-slate-100 rounded-xl shadow-2xl w-full ${variant === 'voucher' ? 'max-w-[1500px] voucher-v3-shell' : wide ? 'max-w-6xl' : 'max-w-lg'} max-h-[95vh] flex flex-col animate-slide-up`}>
        <div className={`flex items-center justify-between px-6 py-4 border-b border-gray-100 dark:border-slate-700 ${variant === 'voucher' ? 'voucher-v3-header' : ''}`}>
          <h2 className="text-lg font-bold text-gray-800 dark:text-slate-100">{title}</h2>
          <button type="button" aria-label="إغلاق النافذة" onClick={onClose} className="text-gray-400 hover:text-gray-600 dark:hover:text-slate-200 transition-colors p-1 rounded-lg hover:bg-gray-100 dark:hover:bg-slate-700 dark:text-slate-300">
            <X className="w-5 h-5" />
          </button>
        </div>
        <div className={`px-3 sm:px-6 py-4 overflow-y-auto flex-1 ${variant === 'voucher' ? 'voucher-v3-body' : ''}`}>{children}</div>
        {footer && <div className={`px-3 sm:px-6 py-3 border-t border-gray-100 dark:border-slate-700 flex gap-3 justify-start ${variant === 'voucher' ? 'voucher-v3-footer' : ''}`}>{footer}</div>}
      </div>
    </div>
  );
  return createPortal(dialog, document.body);
}
