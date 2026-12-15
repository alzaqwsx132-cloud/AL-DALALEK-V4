import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';

function formatPrintDate() {
  return new Intl.DateTimeFormat('ar-IQ', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Asia/Baghdad',
  }).format(new Date());
}

/**
 * Adds a repeated print header outside #root so it remains visible when
 * voucher printing hides the application root. The page-number footer is
 * rendered by the @page margin box in index.css.
 */
export default function PrintPageChrome() {
  const timeRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const updateTime = () => {
      if (timeRef.current) timeRef.current.textContent = 'تاريخ ووقت الطباعة: ' + formatPrintDate();
    };
    updateTime();
    window.addEventListener('beforeprint', updateTime);
    return () => window.removeEventListener('beforeprint', updateTime);
  }, []);

  return createPortal(
    <div className="dalalek-print-meta" aria-hidden="true" dir="rtl">
      <strong>نظام إدارة الدبالك</strong>
      <span ref={timeRef}>تاريخ ووقت الطباعة: {formatPrintDate()}</span>
    </div>,
    document.body,
  );
}
