'use client';

import { useEffect, useState } from 'react';
import Swal from 'sweetalert2';

import { AdminConfig, MemoConfig } from '@/lib/admin.types';
import {
  DEFAULT_MEMO_TAG_LABELS,
  DEFAULT_NON_CHAT_TAG_LIMITS,
  MEMO_MAX_CONTENT_LENGTH,
  MEMO_MAX_NON_CHAT_LIMIT,
  MEMO_MAX_PAGE_SIZE,
  MEMO_MAX_TOTAL_LIMIT,
  MEMO_MIN_PAGE_SIZE,
  MEMO_MIN_TOTAL_LIMIT,
  MEMO_PAGE_SIZE,
  MEMO_TAG_KEYS,
  MEMO_TAG_LABEL_MAX_LENGTH,
  NON_CHAT_MEMO_TAG_KEYS,
  resolveMemoConfig,
  resolveMemoTagLabels,
  resolveNonChatTagLimits,
} from '@/lib/memo-config';
import {
  MemoTag,
  MemoTagLabels,
  NonChatMemoTag,
  NonChatTagLimits,
} from '@/lib/types';

interface MemoAdminConfigProps {
  config: AdminConfig | null;
  refreshConfig: () => Promise<void>;
}

export default function MemoAdminConfig({
  config,
  refreshConfig,
}: MemoAdminConfigProps) {
  const [form, setForm] = useState<MemoConfig>(() => resolveMemoConfig(config));
  const [tagLabels, setTagLabels] = useState<MemoTagLabels>(() =>
    resolveMemoTagLabels(config?.MemoConfig?.TagLabels)
  );
  const [nonChatLimits, setNonChatLimits] = useState<NonChatTagLimits>(() =>
    resolveNonChatTagLimits(config?.MemoConfig?.NonChatTagLimits)
  );
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const resolved = resolveMemoConfig(config);
    setForm(resolved);
    setTagLabels(resolveMemoTagLabels(resolved.TagLabels));
    setNonChatLimits(resolveNonChatTagLimits(resolved.NonChatTagLimits));
  }, [config]);

  const handleNumberChange = (
    key: Exclude<
      keyof MemoConfig,
      'ReadOnlyForUsers' | 'TagLabels' | 'NonChatTagLimits'
    >,
    raw: string
  ) => {
    const parsed = Number.parseInt(raw, 10);
    setForm((prev) => ({
      ...prev,
      [key]: Number.isFinite(parsed) ? parsed : 0,
    }));
  };

  const handleTagLabelChange = (tagKey: MemoTag, value: string) => {
    setTagLabels((prev) => ({
      ...prev,
      [tagKey]: value,
    }));
  };

  const handleNonChatLimitChange = (tagKey: NonChatMemoTag, raw: string) => {
    const parsed = Number.parseInt(raw, 10);
    setNonChatLimits((prev) => ({
      ...prev,
      [tagKey]: Number.isFinite(parsed) ? parsed : 0,
    }));
  };

  const handleResetTagLabels = () => {
    setTagLabels({ ...DEFAULT_MEMO_TAG_LABELS });
  };

  const handleResetNonChatLimits = () => {
    setNonChatLimits({ ...DEFAULT_NON_CHAT_TAG_LIMITS });
  };

  const handleSave = async () => {
    if (
      form.MaxMemos < MEMO_MIN_TOTAL_LIMIT ||
      form.MaxMemos > MEMO_MAX_TOTAL_LIMIT
    ) {
      await Swal.fire({
        icon: 'error',
        title: '参数超出范围',
        text: `闲聊分类滚动上限需在 ${MEMO_MIN_TOTAL_LIMIT} ~ ${MEMO_MAX_TOTAL_LIMIT} 之间`,
      });
      return;
    }

    const currentPageSize = form.PageSize ?? MEMO_PAGE_SIZE;
    if (
      currentPageSize < MEMO_MIN_PAGE_SIZE ||
      currentPageSize > MEMO_MAX_PAGE_SIZE
    ) {
      await Swal.fire({
        icon: 'error',
        title: '参数超出范围',
        text: `每页显示条数需在 ${MEMO_MIN_PAGE_SIZE} ~ ${MEMO_MAX_PAGE_SIZE} 之间`,
      });
      return;
    }

    const cleanedTags: MemoTagLabels = { ...DEFAULT_MEMO_TAG_LABELS };
    for (const key of MEMO_TAG_KEYS) {
      const trimmed = (tagLabels[key] || '').trim();
      if (!trimmed) {
        await Swal.fire({
          icon: 'error',
          title: '分类标签名称不能为空',
          text: `请为默认分类「${DEFAULT_MEMO_TAG_LABELS[key]}」填写 1~${MEMO_TAG_LABEL_MAX_LENGTH} 字名称`,
        });
        return;
      }
      if (trimmed.length > MEMO_TAG_LABEL_MAX_LENGTH) {
        await Swal.fire({
          icon: 'error',
          title: '分类标签名称过长',
          text: `分类「${trimmed}」最多支持 ${MEMO_TAG_LABEL_MAX_LENGTH} 个字符`,
        });
        return;
      }
      cleanedTags[key] = trimmed;
    }

    for (const key of NON_CHAT_MEMO_TAG_KEYS) {
      const val = nonChatLimits[key];
      if (!Number.isInteger(val) || val < 0 || val > MEMO_MAX_NON_CHAT_LIMIT) {
        await Swal.fire({
          icon: 'error',
          title: '分类上限超出范围',
          text: `「${cleanedTags[key]}」分类上限需在 0 ~ ${MEMO_MAX_NON_CHAT_LIMIT} 之间（0 表示不限制）`,
        });
        return;
      }
    }

    setSaving(true);
    try {
      const res = await fetch('/api/admin/memo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...form,
          TagLabels: cleanedTags,
          NonChatTagLimits: nonChatLimits,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || `保存失败 (${res.status})`);
      }

      const trimmedMsg =
        typeof data.trimmedCount === 'number' && data.trimmedCount > 0
          ? `（已自动清理 ${data.trimmedCount} 条超限非置顶「${cleanedTags.chat}」旧记录）`
          : '';
      await Swal.fire({
        icon: 'success',
        title: '保存成功',
        text: `Write Chat 管理配置已更新${trimmedMsg}`,
        timer: 2200,
        showConfirmButton: false,
      });
      await refreshConfig();
    } catch (err) {
      await Swal.fire({
        icon: 'error',
        title: '保存失败',
        text: err instanceof Error ? err.message : '保存 Write Chat 配置失败',
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className='space-y-6'>
      <div className='rounded-lg border border-violet-200/70 dark:border-violet-800/50 bg-violet-50/50 dark:bg-violet-950/20 p-3.5 text-xs text-violet-800 dark:text-violet-200 leading-relaxed'>
        站长账号始终不受发帖频率限制、分类满额限制与只读维护模式影响，且可编辑任意已发布的 Write Chat 正文与分类。单条内容上限{' '}
        <span className='font-semibold'>{MEMO_MAX_CONTENT_LENGTH}</span> 字，前台按{' '}
        <span className='font-semibold'>{form.PageSize ?? MEMO_PAGE_SIZE}</span> 条/页分页展示（支持 {MEMO_MIN_PAGE_SIZE}~{MEMO_MAX_PAGE_SIZE} 条自定义）。「{tagLabels.chat || DEFAULT_MEMO_TAG_LABELS.chat}」超限自动淘汰本分类最旧非置顶记录，其余 4 个分类满额后不删旧记录而是限制发送。
      </div>

      {/* 闲聊分类滚动上限、每页显示条数 & 只读维护模式 */}
      <div className='grid grid-cols-1 md:grid-cols-3 gap-4'>
        <div className='p-4 rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-50/50 dark:bg-gray-800/40'>
          <label className='block text-sm font-medium text-gray-800 dark:text-gray-200 mb-1'>
            「{tagLabels.chat || DEFAULT_MEMO_TAG_LABELS.chat}」分类滚动上限
          </label>
          <p className='text-xs text-gray-500 dark:text-gray-400 mb-3'>
            默认 500 条（范围 {MEMO_MIN_TOTAL_LIMIT} ~ {MEMO_MAX_TOTAL_LIMIT}
            ）。仅对本分类生效，调小后保存将立即清理超出的旧非置顶记录，不影响其他分类。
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

        <div className='p-4 rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-50/50 dark:bg-gray-800/40'>
          <label className='block text-sm font-medium text-gray-800 dark:text-gray-200 mb-1'>
            每页显示条数
          </label>
          <p className='text-xs text-gray-500 dark:text-gray-400 mb-3'>
            默认 {MEMO_PAGE_SIZE} 条/页，支持自定义 {MEMO_MIN_PAGE_SIZE} ~{' '}
            {MEMO_MAX_PAGE_SIZE} 条，超出后在底部自动分页。
          </p>
          <input
            type='number'
            min={MEMO_MIN_PAGE_SIZE}
            max={MEMO_MAX_PAGE_SIZE}
            value={form.PageSize ?? MEMO_PAGE_SIZE}
            onChange={(e) => handleNumberChange('PageSize', e.target.value)}
            className='w-full px-3 py-2 text-sm rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-violet-500'
          />
        </div>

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
              开启后，普通用户仅可浏览和查看，无法发布新的 Write Chat；站长与管理员仍可正常发布公告或回复。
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

      {/* 分类标签名称与非闲聊独立上限 */}
      <div className='p-4 rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-50/50 dark:bg-gray-800/40 space-y-3'>
        <div className='flex flex-wrap items-center justify-between gap-2'>
          <div>
            <h4 className='text-sm font-medium text-gray-800 dark:text-gray-200'>
              Write Chat 分类标签名称与独立上限
            </h4>
            <p className='text-xs text-gray-500 dark:text-gray-400 mt-0.5'>
              支持自定义 5 个分类显示名称（1~{MEMO_TAG_LABEL_MAX_LENGTH} 字），改名后历史 Write Chat 自动同步。非闲聊 4 个分类可各自设置硬上限（默认 200，范围 0~{MEMO_MAX_NON_CHAT_LIMIT}，0=不限），满额后保留旧记录并限制新发。
            </p>
          </div>
          <div className='flex items-center gap-2'>
            <button
              type='button'
              onClick={handleResetTagLabels}
              className='px-2.5 py-1 text-xs font-medium rounded-md border border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors cursor-pointer'
            >
              恢复默认名称
            </button>
            <button
              type='button'
              onClick={handleResetNonChatLimits}
              className='px-2.5 py-1 text-xs font-medium rounded-md border border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors cursor-pointer'
            >
              恢复默认上限
            </button>
          </div>
        </div>

        <div className='grid grid-cols-1 sm:grid-cols-2 md:grid-cols-5 gap-3'>
          {MEMO_TAG_KEYS.map((tagKey, idx) => (
            <div
              key={tagKey}
              className='p-2.5 rounded-lg border border-gray-200/80 dark:border-gray-700/80 bg-white/70 dark:bg-gray-900/40 space-y-2'
            >
              <div>
                <label className='block text-xs text-gray-600 dark:text-gray-400 mb-1'>
                  分类 {idx + 1}（默认：{DEFAULT_MEMO_TAG_LABELS[tagKey]}）
                </label>
                <input
                  type='text'
                  maxLength={MEMO_TAG_LABEL_MAX_LENGTH}
                  value={tagLabels[tagKey]}
                  onChange={(e) => handleTagLabelChange(tagKey, e.target.value)}
                  placeholder={DEFAULT_MEMO_TAG_LABELS[tagKey]}
                  className='w-full px-2.5 py-1.5 text-sm rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-violet-500'
                />
              </div>

              {tagKey === 'chat' ? (
                <div className='text-[11px] text-gray-500 dark:text-gray-400 pt-0.5'>
                  策略：滚动淘汰（上方设上限 {form.MaxMemos}）
                </div>
              ) : (
                <div>
                  <label className='block text-[11px] text-gray-500 dark:text-gray-400 mb-1'>
                    满额禁发上限（0=不限）
                  </label>
                  <input
                    type='number'
                    min={0}
                    max={MEMO_MAX_NON_CHAT_LIMIT}
                    value={nonChatLimits[tagKey]}
                    onChange={(e) =>
                      handleNonChatLimitChange(tagKey, e.target.value)
                    }
                    className='w-full px-2.5 py-1 text-xs rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-violet-500'
                  />
                </div>
              )}
            </div>
          ))}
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
          {saving ? '保存中...' : '保存 Write Chat 配置'}
        </button>
      </div>
    </div>
  );
}
