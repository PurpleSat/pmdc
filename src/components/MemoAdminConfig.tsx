'use client';

import { useEffect, useState } from 'react';
import Swal from 'sweetalert2';

import { AdminConfig, MemoConfig } from '@/lib/admin.types';
import {
  MEMO_MAX_CONTENT_LENGTH,
  MEMO_MAX_TOTAL_LIMIT,
  MEMO_MIN_TOTAL_LIMIT,
  MEMO_PAGE_SIZE,
  resolveMemoConfig,
} from '@/lib/memo-config';

interface MemoAdminConfigProps {
  config: AdminConfig | null;
  refreshConfig: () => Promise<void>;
}

export default function MemoAdminConfig({
  config,
  refreshConfig,
}: MemoAdminConfigProps) {
  const [form, setForm] = useState<MemoConfig>(() => resolveMemoConfig(config));
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setForm(resolveMemoConfig(config));
  }, [config]);

  const handleNumberChange = (
    key: Exclude<keyof MemoConfig, 'ReadOnlyForUsers'>,
    raw: string
  ) => {
    const parsed = Number.parseInt(raw, 10);
    setForm((prev) => ({
      ...prev,
      [key]: Number.isFinite(parsed) ? parsed : 0,
    }));
  };

  const handleSave = async () => {
    if (
      form.MaxMemos < MEMO_MIN_TOTAL_LIMIT ||
      form.MaxMemos > MEMO_MAX_TOTAL_LIMIT
    ) {
      await Swal.fire({
        icon: 'error',
        title: '参数超出范围',
        text: `总条数上限需在 ${MEMO_MIN_TOTAL_LIMIT} ~ ${MEMO_MAX_TOTAL_LIMIT} 之间`,
      });
      return;
    }

    setSaving(true);
    try {
      const res = await fetch('/api/admin/memo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || `保存失败 (${res.status})`);
      }

      const trimmedMsg =
        typeof data.trimmedCount === 'number' && data.trimmedCount > 0
          ? `（已自动清理 ${data.trimmedCount} 条超限非置顶旧记录）`
          : '';
      await Swal.fire({
        icon: 'success',
        title: '保存成功',
        text: `Memo 管理配置已更新${trimmedMsg}`,
        timer: 2200,
        showConfirmButton: false,
      });
      await refreshConfig();
    } catch (err) {
      await Swal.fire({
        icon: 'error',
        title: '保存失败',
        text: err instanceof Error ? err.message : '保存 Memo 配置失败',
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className='space-y-6'>
      <div className='rounded-lg border border-violet-200/70 dark:border-violet-800/50 bg-violet-50/50 dark:bg-violet-950/20 p-3.5 text-xs text-violet-800 dark:text-violet-200 leading-relaxed'>
        站长账号始终不受发帖频率限制与只读维护模式影响。单条内容上限当前为{' '}
        <span className='font-semibold'>{MEMO_MAX_CONTENT_LENGTH}</span> 字，前台按{' '}
        <span className='font-semibold'>{MEMO_PAGE_SIZE}</span> 条/页分页展示，置顶记录在达到总条数上限时受保护不会被自动淘汰。
      </div>

      {/* 总条数上限 */}
      <div className='grid grid-cols-1 md:grid-cols-2 gap-4'>
        <div className='p-4 rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-50/50 dark:bg-gray-800/40'>
          <label className='block text-sm font-medium text-gray-800 dark:text-gray-200 mb-1'>
            Memo 总条数上限
          </label>
          <p className='text-xs text-gray-500 dark:text-gray-400 mb-3'>
            默认 500 条，允许范围 {MEMO_MIN_TOTAL_LIMIT} ~ {MEMO_MAX_TOTAL_LIMIT}
            。调小上限后保存将立即清理超出的旧非置顶记录。
          </p>
          <input
            type='number'
            min={MEMO_MIN_TOTAL_LIMIT}
            max={MEMO_MAX_TOTAL_LIMIT}
            value={form.MaxMemos}
            onChange={(e) => handleNumberChange('MaxMemos', e.target.value)}
            className='w-full px-3 py-2 text-sm rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-violet-500'
          />
        </div>

        {/* 只读维护模式 */}
        <div className='p-4 rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-50/50 dark:bg-gray-800/40 flex flex-col justify-between'>
          <div>
            <div className='flex items-center justify-between gap-2 mb-1'>
              <span className='text-sm font-medium text-gray-800 dark:text-gray-200'>
                普通用户只读维护模式
              </span>
              <button
                type='button'
                role='switch'
                aria-checked={form.ReadOnlyForUsers}
                onClick={() =>
                  setForm((prev) => ({
                    ...prev,
                    ReadOnlyForUsers: !prev.ReadOnlyForUsers,
                  }))
                }
                className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors cursor-pointer ${
                  form.ReadOnlyForUsers
                    ? 'bg-amber-500'
                    : 'bg-gray-300 dark:bg-gray-600'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                    form.ReadOnlyForUsers ? 'translate-x-6' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>
            <p className='text-xs text-gray-500 dark:text-gray-400'>
              开启后，普通用户仅可浏览和查看，无法发布新内容；站长与管理员仍可正常发布公告或回复。
            </p>
          </div>
          <div className='mt-3 text-xs font-medium'>
            当前状态：
            {form.ReadOnlyForUsers ? (
              <span className='text-amber-600 dark:text-amber-400'>
                已开启（仅站长/管理员可发帖）
              </span>
            ) : (
              <span className='text-emerald-600 dark:text-emerald-400'>
                正常开放（全员按频控发帖）
              </span>
            )}
          </div>
        </div>
      </div>

      {/* 普通用户与管理员发帖频率限制 */}
      <div className='grid grid-cols-1 md:grid-cols-2 gap-4'>
        <div className='p-4 rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-50/50 dark:bg-gray-800/40 space-y-3'>
          <div>
            <h4 className='text-sm font-medium text-gray-800 dark:text-gray-200'>
              普通用户发帖频率限制
            </h4>
            <p className='text-xs text-gray-500 dark:text-gray-400 mt-0.5'>
              时间窗口或允许条数任一项设为 0 即表示不限制。
            </p>
          </div>
          <div className='grid grid-cols-2 gap-3'>
            <div>
              <label className='block text-xs text-gray-600 dark:text-gray-400 mb-1'>
                时间窗口（分钟）
              </label>
              <input
                type='number'
                min={0}
                max={1440}
                value={form.UserRateLimitWindowMinutes}
                onChange={(e) =>
                  handleNumberChange(
                    'UserRateLimitWindowMinutes',
                    e.target.value
                  )
                }
                className='w-full px-3 py-1.5 text-sm rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-violet-500'
              />
            </div>
            <div>
              <label className='block text-xs text-gray-600 dark:text-gray-400 mb-1'>
                窗口内允许条数
              </label>
              <input
                type='number'
                min={0}
                max={1000}
                value={form.UserRateLimitCount}
                onChange={(e) =>
                  handleNumberChange('UserRateLimitCount', e.target.value)
                }
                className='w-full px-3 py-1.5 text-sm rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-violet-500'
              />
            </div>
          </div>
          <p className='text-xs text-gray-500 dark:text-gray-400'>
            生效效果：
            {form.UserRateLimitCount <= 0 ||
            form.UserRateLimitWindowMinutes <= 0
              ? '不限制普通用户发帖频率'
              : `每 ${form.UserRateLimitWindowMinutes} 分钟最多发布 ${form.UserRateLimitCount} 条`}
          </p>
        </div>

        <div className='p-4 rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-50/50 dark:bg-gray-800/40 space-y-3'>
          <div>
            <h4 className='text-sm font-medium text-gray-800 dark:text-gray-200'>
              管理员发帖频率限制
            </h4>
            <p className='text-xs text-gray-500 dark:text-gray-400 mt-0.5'>
              时间窗口或允许条数任一项设为 0 即表示管理员不受限。
            </p>
          </div>
          <div className='grid grid-cols-2 gap-3'>
            <div>
              <label className='block text-xs text-gray-600 dark:text-gray-400 mb-1'>
                时间窗口（分钟）
              </label>
              <input
                type='number'
                min={0}
                max={1440}
                value={form.AdminRateLimitWindowMinutes}
                onChange={(e) =>
                  handleNumberChange(
                    'AdminRateLimitWindowMinutes',
                    e.target.value
                  )
                }
                className='w-full px-3 py-1.5 text-sm rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-violet-500'
              />
            </div>
            <div>
              <label className='block text-xs text-gray-600 dark:text-gray-400 mb-1'>
                窗口内允许条数
              </label>
              <input
                type='number'
                min={0}
                max={1000}
                value={form.AdminRateLimitCount}
                onChange={(e) =>
                  handleNumberChange('AdminRateLimitCount', e.target.value)
                }
                className='w-full px-3 py-1.5 text-sm rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-violet-500'
              />
            </div>
          </div>
          <p className='text-xs text-gray-500 dark:text-gray-400'>
            生效效果：
            {form.AdminRateLimitCount <= 0 ||
            form.AdminRateLimitWindowMinutes <= 0
              ? '不限制管理员发帖频率'
              : `每 ${form.AdminRateLimitWindowMinutes} 分钟最多发布 ${form.AdminRateLimitCount} 条`}
          </p>
        </div>
      </div>

      <div className='flex justify-end'>
        <button
          type='button'
          disabled={saving}
          onClick={handleSave}
          className='px-4 py-2 bg-violet-600 hover:bg-violet-700 disabled:opacity-50 text-white text-sm font-medium rounded-md transition-colors cursor-pointer'
        >
          {saving ? '保存中...' : '保存 Memo 配置'}
        </button>
      </div>
    </div>
  );
}
