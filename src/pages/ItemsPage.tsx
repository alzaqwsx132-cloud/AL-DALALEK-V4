import { signItemAttachments } from '@/lib/database';
import { useEffect, useState } from 'react';
import { openPrintDialog } from '@/lib/printSettings';
import { Plus, Pencil, Trash2, Search, Package, ImagePlus, X, Upload, Printer, FileText, Download, Eye, ZoomIn, Warehouse } from 'lucide-react';
import { fetchItems, createItem, updateItem, deleteItem, uploadItemImage, deleteItemImage, uploadItemFile, logAudit } from '@/lib/database';
import { dablakCopyCounts, dablakTypeLabels, type DablakCopyCount, type DablakType, type Item } from '@/lib/supabase';
import { useAuth } from '@/lib/auth';
import { useToast } from '@/components/Toast';
import Modal from '@/components/Modal';
import ItemStockModal from '@/components/ItemStockModal';
import ConfirmDialog from '@/components/ConfirmDialog';

type FormData = {
  name: string;
  code: string;
  unit: string;
  category: string;
  dablak_type: DablakType | '';
  dablak_copy_count: `${DablakCopyCount}` | '';
  description: string;
  image_url: string;
  file_url: string;
  file_name: string;
};

const emptyForm: FormData = {
  name: '', code: '', unit: 'قطعة', category: '', dablak_type: '', dablak_copy_count: '',
  description: '', image_url: '', file_url: '', file_name: '',
};

export default function ItemsPage({ onOpenMovements }: { onOpenMovements?: (itemId: string) => void }) {
  const { user, hasPermission } = useAuth();
  const canViewStock = hasPermission('balances', 'view') && hasPermission('warehouses', 'view');
  const { show } = useToast();
  const [items, setItems] = useState<Item[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<Item | null>(null);
  const [form, setForm] = useState<FormData>(emptyForm);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadingFile, setUploadingFile] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Item | null>(null);
  const [zoomImage, setZoomImage] = useState<string | null>(null);
  const [attachmentUrls, setAttachmentUrls] = useState<Record<string,string>>({});
  const attachmentUrl = (url: string) => attachmentUrls[url] ?? url;
  const [stockItem, setStockItem] = useState<Item | null>(null);
  const [removedAttachments, setRemovedAttachments] = useState<string[]>([]);
  const queueRemovedAttachment = (url: string) => {
    if (!url) return;
    setRemovedAttachments((current) => current.includes(url) ? current : [...current, url]);
  };

  const load = async () => {
    try {
      setLoading(true);
      const data = await fetchItems();
      setItems(data);
    } catch (err) {
      show('فشل تحميل الأصناف', 'error');
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, []);

  useEffect(() => {
    const urls = [...items.flatMap(item => [item.image_url, item.file_url]), form.image_url, form.file_url]
      .filter((url): url is string => Boolean(url));
    let active = true;
    const refreshAttachments = async () => {
      try {
        const signed = await signItemAttachments(urls);
        if (active) setAttachmentUrls(signed);
      } catch {
        if (active) setAttachmentUrls({});
      }
    };
    void refreshAttachments();
    const timer = window.setInterval(refreshAttachments, 10 * 60 * 1000);
    return () => { active = false; window.clearInterval(timer); };
  }, [items, form.image_url, form.file_url]);


  const filtered = items.filter(
    (i) =>
      i.name.toLowerCase().includes(search.toLowerCase()) ||
      i.code.toLowerCase().includes(search.toLowerCase()) ||
      (i.category ?? '').toLowerCase().includes(search.toLowerCase())
  );

  const openAdd = () => {
    setEditingItem(null);
    setRemovedAttachments([]);
    setForm(emptyForm);
    setModalOpen(true);
  };

  const openEdit = (item: Item) => {
    setEditingItem(item);
    setRemovedAttachments([]);
    setForm({
      name: item.name,
      code: item.code,
      unit: item.unit,
      category: item.category ?? '',
      dablak_type: item.dablak_type ?? '',
      dablak_copy_count: item.dablak_copy_count == null ? '' : `${item.dablak_copy_count}`,
      description: item.description ?? '',
      image_url: item.image_url ?? '',
      file_url: item.file_url ?? '',
      file_name: item.file_url ? item.file_url.split('/').pop() ?? '' : '',
    });
    setModalOpen(true);
  };

  const handleImageUpload = async (file: File) => {
    const previousUrl = form.image_url;
    setUploading(true);
    try {
      const url = await uploadItemImage(file);
      if (previousUrl && previousUrl !== url) queueRemovedAttachment(previousUrl);
      setForm((prev) => ({ ...prev, image_url: url }));
      show('تم رفع الصورة بنجاح');
    } catch {
      show('فشل رفع الصورة', 'error');
    } finally {
      setUploading(false);
    }
  };

  const handleFileUpload = async (file: File) => {
    const previousUrl = form.file_url;
    setUploadingFile(true);
    try {
      const url = await uploadItemFile(file);
      if (previousUrl && previousUrl !== url) queueRemovedAttachment(previousUrl);
      setForm((prev) => ({ ...prev, file_url: url, file_name: file.name }));
      show('تم رفع الملف بنجاح');
    } catch {
      show('فشل رفع الملف', 'error');
    } finally {
      setUploadingFile(false);
    }
  };

  const handleRemoveImage = () => {
    queueRemovedAttachment(form.image_url);
    setForm((prev) => ({ ...prev, image_url: '' }));
  };

  const handleRemoveFile = () => {
    queueRemovedAttachment(form.file_url);
    setForm((prev) => ({ ...prev, file_url: '', file_name: '' }));
  };

  const handleSave = async () => {
    if (!hasPermission('items', editingItem ? 'edit' : 'add')) return;
    if (!form.name.trim()) {
      show('الرجاء إدخال اسم الصنف', 'error');
      return;
    }
    const copyCount = dablakCopyCounts.find((count) => String(count) === form.dablak_copy_count);
    if ((form.dablak_type && !Object.prototype.hasOwnProperty.call(dablakTypeLabels, form.dablak_type)) ||
        (form.dablak_copy_count && !copyCount)) {
      show('اختر نوع الدبلك وعدد النسخ من القوائم المتاحة', 'error');
      return;
    }
    setSaving(true);
    try {
      const payload = {
        name: form.name.trim(),
        unit: form.unit.trim() || 'قطعة',
        category: form.category.trim() || null,
        // Omit untouched specifications so older schemas can still save ordinary item data.
        ...(form.dablak_type || editingItem?.dablak_type ? { dablak_type: form.dablak_type || null } : {}),
        ...(copyCount || editingItem?.dablak_copy_count ? { dablak_copy_count: copyCount ?? null } : {}),
        description: form.description.trim() || null,
        image_url: form.image_url || null,
        file_url: form.file_url || null,
      };
      if (editingItem) {
        await updateItem(editingItem.id, { ...payload, code: form.code.trim() });
        await logAudit('update', 'items', `تعديل الصنف ${form.name}`, user?.username, editingItem.id);
        show('تم تعديل الصنف بنجاح');
      } else {
        const newItem = await createItem({ ...payload, code: form.code.trim() || undefined });
        await logAudit('create', 'items', `إضافة الصنف ${form.name}`, user?.username, newItem.id);
        show('تم إضافة الصنف بنجاح');
      }
      const stillUsed = new Set([payload.image_url, payload.file_url].filter(Boolean));
      await Promise.all(removedAttachments
        .filter((url) => !stillUsed.has(url))
        .map((url) => deleteItemImage(url).catch(() => undefined)));
      setRemovedAttachments([]);
      setModalOpen(false);
      await load();
    } catch (err: unknown) {
      const msg = typeof err === 'object' && err !== null && 'message' in err ? String(err.message) : '';
      if (/schema cache|does not exist/i.test(msg) && /dablak_(type|copy_count)/.test(msg)) {
        show('يلزم تحديث قاعدة البيانات قبل حفظ نوع الدبلك وعدد النسخ', 'error');
      } else {
        show(msg.includes('duplicate') || msg.includes('unique') ? 'كود الصنف مستخدم بالفعل' : 'فشل الحفظ', 'error');
      }
      console.error(err);
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget || !hasPermission('items', 'delete')) return;
    try {
      await deleteItem(deleteTarget.id);
      await logAudit('delete', 'items', `حذف الصنف ${deleteTarget.name}`, user?.username, deleteTarget.id);
      const attachments = [deleteTarget.image_url, deleteTarget.file_url].filter((url): url is string => Boolean(url));
      await Promise.all(attachments.map((url) => deleteItemImage(url).catch(() => undefined)));
      show('تم حذف الصنف بنجاح');
      setDeleteTarget(null);
      await load();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('restrict') || msg.includes('foreign key')) {
        show('لا يمكن حذف الصنف لوجود سندات مرتبطة به', 'error');
      } else {
        show('فشل حذف الصنف', 'error');
      }
      console.error(err);
    }
  };


  const isImageFile = (url: string) => {
    const ext = url.split('.').pop()?.toLowerCase() ?? '';
    return ['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', 'bmp'].includes(ext);
  };

  const inputClass = "w-full px-3 py-2 border border-gray-200 dark:border-slate-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-400 text-sm bg-white dark:bg-slate-700 dark:text-slate-100";
  const labelClass = "block text-sm font-medium text-gray-700 dark:text-slate-300 mb-1.5";

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between flex-wrap gap-4 print:hidden">
        <div>
          <h1 className="text-2xl font-bold text-gray-800 dark:text-slate-100">إدارة الأصناف</h1>
          <p className="text-gray-500 dark:text-slate-400 text-sm mt-1">إضافة وتعديل وحذف أصناف المستودع — الكود يُولّد تلقائياً</p>
        </div>
        <div className="flex items-center gap-2">
          {hasPermission('items', 'print') && <button onClick={() => openPrintDialog()} className="flex items-center gap-2 px-4 py-2.5 bg-white dark:bg-slate-700 border border-gray-200 dark:border-slate-600 text-gray-700 dark:text-slate-200 rounded-lg hover:bg-gray-50 dark:hover:bg-slate-600 transition-colors font-medium text-sm shadow-sm">
            <Printer className="w-4 h-4" />
            طباعة
          </button>}
          {hasPermission('items', 'add') && (
            <button onClick={openAdd} className="flex items-center gap-2 px-4 py-2.5 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors font-medium text-sm shadow-sm">
              <Plus className="w-4 h-4" />
              إضافة صنف
            </button>
          )}
        </div>
      </div>

      {/* Search */}
      <div className="relative print:hidden">
        <Search className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400 dark:text-slate-500" />
        <input type="text" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="بحث بالاسم أو الكود أو الفئة..."
          className="w-full pr-10 pl-4 py-2.5 border border-gray-200 dark:border-slate-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-400 text-sm bg-white dark:bg-slate-700 dark:text-slate-100" />
      </div>

      {/* Printable header */}
      <div className="hidden print:block mb-4">
        <h1 className="text-xl font-bold text-center">قائمة الأصناف</h1>
        <p className="text-sm text-center text-gray-600 dark:text-slate-300">تاريخ التقرير: {new Date().toLocaleDateString('ar-EG-u-nu-latn')}</p>
      </div>

      {/* Grid of item cards */}
      {loading ? (
        <div className="bg-white dark:bg-slate-800 rounded-xl border border-gray-100 dark:border-slate-700 px-6 py-12 text-center text-gray-400 dark:text-slate-500">
          <Package className="w-12 h-12 mx-auto mb-3 text-gray-200 dark:text-slate-600 animate-pulse" />
          <p className="text-sm">جاري التحميل...</p>
        </div>
      ) : filtered.length === 0 ? (
        <div className="bg-white dark:bg-slate-800 rounded-xl border border-gray-100 dark:border-slate-700 px-6 py-12 text-center text-gray-400 dark:text-slate-500">
          <Package className="w-12 h-12 mx-auto mb-3 text-gray-200 dark:text-slate-600" />
          <p className="text-sm">{search ? 'لا توجد نتائج مطابقة' : 'لا توجد أصناف بعد. اضغط "إضافة صنف" للبدء'}</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4 print:grid-cols-3">
          {filtered.map((item) => (
            <div key={item.id} className="bg-white dark:bg-slate-800 rounded-xl border border-gray-100 dark:border-slate-700 overflow-hidden hover:shadow-lg transition-all group print:break-inside-avoid">
              {/* Image */}
              <div className="h-48 bg-gray-50 dark:bg-slate-700/50 flex items-center justify-center relative overflow-hidden p-2">
                {item.image_url ? (
                  <>
                    <img src={attachmentUrl(item.image_url)} alt={item.name} className="w-full h-full object-contain group-hover:scale-105 transition-transform duration-300 cursor-zoom-in print:break-inside-avoid" onClick={() => setZoomImage(item.image_url!)} />
                    <button onClick={() => setZoomImage(item.image_url!)} className="absolute bottom-2 left-2 p-1.5 bg-white/90 dark:bg-slate-800/90 text-gray-600 dark:text-slate-300 rounded-lg shadow-sm print:hidden">
                      <ZoomIn className="w-4 h-4" />
                    </button>
                  </>
                ) : item.file_url && isImageFile(item.file_url) ? (
                  <img src={attachmentUrl(item.file_url)} alt={item.name} className="w-full h-full object-contain cursor-zoom-in" onClick={() => setZoomImage(item.file_url!)} />
                ) : item.file_url ? (
                  <a href={attachmentUrl(item.file_url)} target="_blank" rel="noopener noreferrer" className="flex flex-col items-center gap-2 text-gray-400 dark:text-slate-500 hover:text-blue-500 transition-colors dark:hover:text-blue-400">
                    <FileText className="w-12 h-12" />
                    <span className="text-xs">{item.file_url.split('/').pop()}</span>
                  </a>
                ) : (
                  <Package className="w-12 h-12 text-gray-200 dark:text-slate-600" />
                )}
                <div className="absolute top-2 right-2 flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity print:hidden">
                  {hasPermission('items', 'edit') && (
                    <button onClick={() => openEdit(item)} className="p-1.5 bg-white/90 dark:bg-slate-800/90 text-gray-600 dark:text-slate-300 hover:text-blue-600 rounded-lg shadow-sm transition-colors dark:hover:text-blue-300">
                      <Pencil className="w-4 h-4" />
                    </button>
                  )}
                  {hasPermission('items', 'delete') && (
                    <button onClick={() => setDeleteTarget(item)} className="p-1.5 bg-white/90 dark:bg-slate-800/90 text-gray-600 dark:text-slate-300 hover:text-red-600 rounded-lg shadow-sm transition-colors dark:hover:text-red-300">
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </div>
              {/* Info */}
              <div className="p-4">
                <div className="flex items-start justify-between mb-2">
                  <h3 className="font-bold text-gray-800 dark:text-slate-100 text-sm">{item.name}</h3>
                  <code className="bg-gray-100 dark:bg-slate-700 px-1.5 py-0.5 rounded text-[10px] text-gray-500 dark:text-slate-400 shrink-0">{item.code}</code>
                </div>
                <div className="flex items-center gap-2 flex-wrap mb-2">
                  <span className="text-xs text-gray-500 dark:text-slate-400">{item.unit}</span>
                  {item.category && (
                    <span className="bg-blue-50 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300 px-2 py-0.5 rounded-full text-[10px]">{item.category}</span>
                  )}
                </div>
                {(item.dablak_type || item.dablak_copy_count != null) && (
                  <p className="mb-2 text-xs text-gray-600 dark:text-slate-300">
                    {item.dablak_type && <span>نوع الدبلك: {dablakTypeLabels[item.dablak_type]}</span>}
                    {item.dablak_type && item.dablak_copy_count != null && <span aria-hidden="true"> · </span>}
                    {item.dablak_copy_count != null && <span>عدد النسخ: {item.dablak_copy_count}</span>}
                  </p>
                )}
                {item.description && (
                  <p className="text-xs text-gray-400 dark:text-slate-500 mt-1 line-clamp-2">{item.description}</p>
                )}
                {onOpenMovements && <button onClick={() => onOpenMovements(item.id)}
                  className="text-xs text-blue-700 hover:underline dark:text-blue-300 print:hidden">حركة الصنف</button>}
                {item.file_url && (
                  <div className="flex items-center gap-2 mt-2">
                    <a href={attachmentUrl(item.file_url)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-[10px] text-blue-600 dark:text-blue-400 hover:underline">
                      <Eye className="w-3 h-3" />
                      عرض الملف
                    </a>
                    <a href={attachmentUrl(item.file_url)} download className="inline-flex items-center gap-1 text-[10px] text-gray-500 dark:text-slate-400 hover:underline">
                      <Download className="w-3 h-3" />
                      تحميل
                    </a>
                  </div>
                )}
                {canViewStock && <button onClick={() => setStockItem(item)} className="mt-2 w-full flex items-center justify-center gap-1.5 text-xs font-medium text-gray-600 dark:text-slate-300 bg-gray-50 dark:bg-slate-700 hover:bg-gray-100 dark:hover:bg-slate-600 rounded-lg py-1.5 transition-colors print:hidden">
                  <Warehouse className="w-3.5 h-3.5" />
                  الكميات في المستودعات
                </button>}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Print footer */}
      <div className="hidden print:block mt-6 text-center text-xs text-gray-500 dark:text-slate-300">
        <p>تم إنشاء هذا التقرير بواسطة نظام إدارة المستودع — {new Date().toLocaleString('ar-EG-u-nu-latn')}</p>
      </div>

      {/* Image Zoom Modal */}
      {zoomImage && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 animate-fade-in print:hidden" onClick={() => setZoomImage(null)}>
          <div className="relative max-w-4xl max-h-[90vh]">
            <img src={attachmentUrl(zoomImage)} alt="تكبير" className="max-w-full max-h-[90vh] object-contain rounded-lg" />
            <button onClick={() => setZoomImage(null)} className="absolute top-2 right-2 p-2 bg-white/90 text-gray-700 rounded-lg hover:bg-white shadow-lg dark:text-slate-100 dark:hover:bg-slate-700">
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>
      )}

      {canViewStock && stockItem && <ItemStockModal item={stockItem} onClose={() => setStockItem(null)} />}

      {/* Add/Edit Modal */}
      <Modal open={modalOpen && hasPermission('items', editingItem ? 'edit' : 'add')} onClose={() => { setModalOpen(false); setRemovedAttachments([]); }} title={editingItem ? 'تعديل صنف' : 'إضافة صنف جديد'}
        footer={
          <>
            <button onClick={handleSave} disabled={saving} className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors font-medium text-sm disabled:opacity-50">
              {saving ? 'جاري الحفظ...' : 'حفظ'}
            </button>
            <button onClick={() => { setModalOpen(false); setRemovedAttachments([]); }} className="px-4 py-2 bg-gray-100 dark:bg-slate-700 text-gray-700 dark:text-slate-200 rounded-lg hover:bg-gray-200 dark:hover:bg-slate-600 transition-colors font-medium text-sm">إلغاء</button>
          </>
        }
      >
        <div className="space-y-4 py-2">
          {/* Image upload */}
          <div>
            <label className={labelClass}>صورة الصنف</label>
            {form.image_url ? (
              <div className="relative w-full h-44 rounded-lg overflow-hidden border border-gray-200 dark:border-slate-600 group bg-gray-50 dark:bg-slate-700/50 flex items-center justify-center p-2">
                <img src={attachmentUrl(form.image_url)} alt="معاينة" className="w-full h-full object-contain" />
                <button type="button" onClick={handleRemoveImage} className="absolute top-2 right-2 p-1.5 bg-red-500 text-white rounded-lg hover:bg-red-600 transition-colors shadow-sm">
                  <X className="w-4 h-4" />
                </button>
              </div>
            ) : (
              <label className="flex flex-col items-center justify-center w-full h-36 border-2 border-dashed border-gray-200 dark:border-slate-600 rounded-lg cursor-pointer hover:border-blue-400 hover:bg-blue-50/30 dark:hover:bg-blue-900/10 transition-all">
                {uploading ? (
                  <div className="flex flex-col items-center gap-2 text-gray-400 dark:text-slate-500">
                    <Upload className="w-6 h-6 animate-pulse" />
                    <span className="text-xs">جاري الرفع...</span>
                  </div>
                ) : (
                  <div className="flex flex-col items-center gap-2 text-gray-400 dark:text-slate-500">
                    <ImagePlus className="w-6 h-6" />
                    <span className="text-xs">اضغط لرفع صورة</span>
                  </div>
                )}
                <input type="file" accept="image/*" className="hidden" onChange={(e) => { const file = e.target.files?.[0]; if (file) handleImageUpload(file); }} />
              </label>
            )}
          </div>

          {/* File upload */}
          <div>
            <label className={labelClass}>ملف الصنف (اختياري — بدل الصورة)</label>
            {form.file_url ? (
              <div className="flex items-center gap-2 w-full p-3 border border-gray-200 dark:border-slate-600 rounded-lg bg-gray-50 dark:bg-slate-700/50">
                <FileText className="w-5 h-5 text-blue-500 shrink-0 dark:text-blue-400" />
                <span className="text-sm text-gray-700 dark:text-slate-300 flex-1 truncate">{form.file_name}</span>
                <a href={attachmentUrl(form.file_url)} target="_blank" rel="noopener noreferrer" className="p-1.5 text-gray-500 dark:text-slate-400 hover:text-blue-600 rounded transition-colors dark:hover:text-blue-300">
                  <Eye className="w-4 h-4" />
                </a>
                <a href={attachmentUrl(form.file_url)} download className="p-1.5 text-gray-500 dark:text-slate-400 hover:text-blue-600 rounded transition-colors dark:hover:text-blue-300">
                  <Download className="w-4 h-4" />
                </a>
                <button type="button" onClick={handleRemoveFile} className="p-1.5 text-red-500 hover:text-red-600 rounded transition-colors dark:text-red-400 dark:hover:text-red-300">
                  <X className="w-4 h-4" />
                </button>
              </div>
            ) : (
              <label className="flex flex-col items-center justify-center w-full h-28 border-2 border-dashed border-gray-200 dark:border-slate-600 rounded-lg cursor-pointer hover:border-blue-400 hover:bg-blue-50/30 dark:hover:bg-blue-900/10 transition-all">
                {uploadingFile ? (
                  <div className="flex flex-col items-center gap-2 text-gray-400 dark:text-slate-500">
                    <Upload className="w-6 h-6 animate-pulse" />
                    <span className="text-xs">جاري الرفع...</span>
                  </div>
                ) : (
                  <div className="flex flex-col items-center gap-2 text-gray-400 dark:text-slate-500">
                    <FileText className="w-6 h-6" />
                    <span className="text-xs">اضغط لرفع ملف (PDF, DOCX, ...)</span>
                  </div>
                )}
                <input type="file" className="hidden" onChange={(e) => { const file = e.target.files?.[0]; if (file) handleFileUpload(file); }} />
              </label>
            )}
          </div>

          <div>
            <label className={labelClass}>اسم الصنف <span className="text-red-500 dark:text-red-400">*</span></label>
            <input type="text" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="مثال: جهاز كمبيوتر" className={inputClass} />
          </div>

          {editingItem && (
            <div>
              <label className={labelClass}>كود الصنف</label>
              <input type="text" value={form.code} readOnly className={`${inputClass} bg-gray-50 dark:bg-slate-700/50 text-gray-500 dark:text-slate-400`} />
              <p className="text-xs text-gray-400 dark:text-slate-500 mt-1">يُولّد تلقائياً عند الإضافة</p>
            </div>
          )}
          {!editingItem && (
            <div className="bg-blue-50 dark:bg-blue-900/20 border border-blue-100 dark:border-blue-800 rounded-lg px-3 py-2">
              <p className="text-xs text-blue-600 dark:text-blue-300">سيتم توليد كود الصنف تلقائياً عند الحفظ</p>
            </div>
          )}

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className={labelClass}>الوحدة</label>
              <input type="text" value={form.unit} onChange={(e) => setForm({ ...form, unit: e.target.value })} placeholder="قطعة" className={inputClass} />
            </div>
            <div>
              <label className={labelClass}>الفئة</label>
              <input type="text" value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} placeholder="مثال: إلكترونيات" className={inputClass} />
            </div>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className={labelClass} htmlFor="item-dablak-type">نوع الدبلك</label>
              <select id="item-dablak-type" className={inputClass} value={form.dablak_type}
                onChange={(e) => setForm({ ...form, dablak_type: e.target.value as FormData['dablak_type'] })}>
                <option value="">غير محدد</option>
                {Object.entries(dablakTypeLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </div>
            <div>
              <label className={labelClass} htmlFor="item-dablak-copy-count">عدد النسخ</label>
              <select id="item-dablak-copy-count" className={inputClass} value={form.dablak_copy_count}
                onChange={(e) => setForm({ ...form, dablak_copy_count: e.target.value as FormData['dablak_copy_count'] })}>
                <option value="">غير محدد</option>
                {dablakCopyCounts.map((count) => <option key={count} value={count}>{count}</option>)}
              </select>
            </div>
          </div>
          <div>
            <label className={labelClass}>الوصف</label>
            <textarea value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="وصف اختياري للصنف..." rows={3} className={`${inputClass} resize-none`} />
          </div>
        </div>
      </Modal>

      <ConfirmDialog open={!!deleteTarget && hasPermission('items', 'delete')} onClose={() => setDeleteTarget(null)} onConfirm={handleDelete}
        title="حذف الصنف" message={`هل أنت متأكد من حذف الصنف "${deleteTarget?.name}"؟ لا يمكن التراجع عن هذا الإجراء.`} />
    </div>
  );
}
