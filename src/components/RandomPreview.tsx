/* eslint-disable @typescript-eslint/no-explicit-any, react-hooks/exhaustive-deps, no-console */

'use client';

import { RefreshCw} from 'lucide-react';
import { useEffect, useState} from 'react';

import VideoCard from '@/components/VideoCard';

// 无观看历史时显示的随机推荐：随机调取 release-calendar 数据
export default function RandomPreview() {
// 随机预览模块状态
const [previewItems, setPreviewItems] = useState<any[]>([]);
const [isPreviewLoading, setIsPreviewLoading] = useState(true);
const [isRefreshing, setIsRefreshing] = useState(false);

// 终极兼容：获取随机预览数据
const fetchRandomPreview = async () => {
setIsRefreshing(true);
if (previewItems.length === 0) setIsPreviewLoading(true);

try {
const res = await fetch('/api/release-calendar');
if (!res.ok) throw new Error('接口状态异常');
const data = await res.json();

let items: any[] = [];

// 1. 深度解析并展平各路神仙 API 的数据结构
if (Array.isArray(data)) {
items = data;
} else if (typeof data === 'object' && data!== null) {
if (Array.isArray(data.data)) items = data.data;
else if (Array.isArray(data.list)) items = data.list;
else if (Array.isArray(data.results)) items = data.results;
else {
Object.values(data).forEach((val: any) => {
if (Array.isArray(val)) items.push(...val);
else if (val?.list && Array.isArray(val.list)) items.push(...val.list);
else if (val?.data && Array.isArray(val.data)) items.push(...val.data);
});
}
}

// 2. 极其宽泛的有效数据过滤
let validItems = items.filter(
(item) => item && (item.title || item.vod_name || item.name) && (item.cover || item.poster || item.pic || item.vod_pic || item.vod_pic_thumb)
);

// 如果带图的数据没有，降级要求，只要有标题就行
if (validItems.length === 0 && items.length > 0) {
validItems = items.filter(item => item && (item.title || item.vod_name || item.name));
}

// 3. 随机打乱数组顺序 (Fisher-Yates 简易版)
validItems.sort(() => 0.5 - Math.random());

// 4. 截取前 12 个并在本地格式化为 VideoCard 所需的严格字段
const selected = validItems.slice(0, 12).map((item) => ({
id: String(item.id || item.douban_id || item.vod_id || Math.random()),
source: 'douban', // 强制指定 source 为 douban，触发底层的全网搜索机制
title: item.title || item.vod_name || item.name || '未知影视',
poster: item.cover || item.poster || item.pic || item.vod_pic || item.vod_pic_thumb || '',
year: item.year || item.vod_year || (item.releaseDate? String(item.releaseDate).slice(0, 4): ''),
episodes: item.episodes || item.total_episodes || 1,
search_title: item.title || item.vod_name || item.name || '',
type: item.type || (item.episodes > 1? 'tv': 'movie'),
}));

setPreviewItems(selected);
} catch (error) {
console.error('获取预览数据失败:', error);
setPreviewItems([]); // 确保出错时重置状态
} finally {
setIsPreviewLoading(false);
setTimeout(() => setIsRefreshing(false), 500);
}
};

// 页面初次加载时获取一次预览数据
useEffect(() => {
fetchRandomPreview();
}, []);

return (
<section className='mb-8'>
<div className='mb-5 flex items-center justify-between px-1 sm:px-0'>
<h2 className='text-xl font-bold text-gray-800 dark:text-gray-200 flex items-center gap-2.5'>
<span className="bg-gradient-to-b from-red-500 to-rose-600 w-1.5 h-5 rounded-full inline-block"></span>
近期热播推荐
</h2>
<button
onClick={fetchRandomPreview}
disabled={isRefreshing}
className='group flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-gray-100 dark:bg-gray-800/60 hover:bg-gray-200 dark:hover:bg-gray-800 transition-colors text-sm text-gray-600 dark:text-gray-300 hover:text-red-500 dark:hover:text-red-400 disabled:opacity-50'
>
<RefreshCw className={`w-3.5 h-3.5 ${isRefreshing? 'animate-spin': 'group-hover:rotate-180 transition-transform duration-500'}`} />
换一换
</button>
</div>

{isPreviewLoading? (
// 加载时的骨架屏 (Skeleton)
<div className='justify-start grid grid-cols-3 gap-x-2 gap-y-14 sm:gap-y-20 px-0 sm:px-2 sm:grid-cols-[repeat(auto-fill,_minmax(11rem,_1fr))] sm:gap-x-8'>
{Array.from({ length: 12}).map((_, i) => (
<div key={i} className="w-full animate-pulse">
<div className="w-full aspect-[2/3] bg-gray-200 dark:bg-gray-800 rounded-xl"></div>
<div className="mt-3 h-4 bg-gray-200 dark:bg-gray-800 rounded w-3/4"></div>
<div className="mt-2 h-3 bg-gray-200 dark:bg-gray-800 rounded w-1/2"></div>
</div>
))}
</div>
): previewItems.length === 0? (
// 接口没数据的 fallback 提示
<div className="flex flex-col items-center justify-center py-16 opacity-60">
<svg xmlns="http://www.w3.org/2000/svg" className="w-12 h-12 mb-3 text-gray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
<path strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" d="M19.428 15.428a2 2 0 00-1.022-.547l-2.387-.477a6 6 0 00-3.86.517l-.318.158a6 6 0 01-3.86.517L6.05 15.21a2 2 0 00-1.806.547M8 4h8l-1 1v5.172a2 2 0 00.586 1.414l5 5c1.26 1.26.367 3.414-1.415 3.414H4.828c-1.782 0-2.674-2.154-1.414-3.414l5-5A2 2 0 009 10.172V5L8 4z" />
</svg>
<p className="text-gray-500 dark:text-gray-400 font-medium">未能获取到推荐数据，请检查后台接口配置</p>
</div>
): (
// 加载完毕的视频卡片列表
<div className='justify-start grid grid-cols-3 gap-x-2 gap-y-14 sm:gap-y-20 px-0 sm:px-2 sm:grid-cols-[repeat(auto-fill,_minmax(11rem,_1fr))] sm:gap-x-8'>
{previewItems.map((item, idx) => (
<div key={idx} className='w-full'>
<VideoCard
query={item.search_title}
id={item.id}
source={item.source}
title={item.title}
poster={item.poster}
year={item.year}
episodes={item.episodes}
from='douban' /* 从 search 改为 douban，这样卡片会告诉播放器开启自动全网嗅探 */
type={item.type}
/>
</div>
))}
</div>
)}
</section>
);
}
