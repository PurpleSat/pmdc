'use client';

import {
  ChevronUp,
  Clock,
  Clover,
  Film,
  Home,
  MessageSquareText,
  Search,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

import { useSite } from './SiteProvider';

interface SidebarContextType {
  isCollapsed: boolean;
}

// 1. Context 默认值改为 false (默认展开)
const SidebarContext = createContext<SidebarContextType>({
  isCollapsed: false,
});

export const useSidebar = () => useContext(SidebarContext);

function formatServerClock(
  ms: number,
  timeZone?: string
): { time: string; date: string } {
  const options: Intl.DateTimeFormatOptions = {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
    ...(timeZone ? { timeZone } : {}),
  };

  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-US', options).formatToParts(new Date(ms));
  } catch {
    parts = new Intl.DateTimeFormat('en-US', {
      ...options,
      timeZone: undefined,
    }).formatToParts(new Date(ms));
  }

  const map: Record<string, string> = {};
  for (const p of parts) {
    map[p.type] = p.value;
  }
  const hour = map.hour === '24' ? '00' : map.hour || '00';
  return {
    time: `${hour}:${map.minute || '00'}:${map.second || '00'}`,
    date: `${map.month || '01'}-${map.day || '01'}-${map.year || '1970'}`,
  };
}

const ServerClock = () => {
  const offsetRef = useRef<number>(0);
  const timeZoneRef = useRef<string | undefined>(undefined);
  const [clock, setClock] = useState<{
    time: string;
    date: string;
    tz: string;
  } | null>(null);

  useEffect(() => {
    let active = true;

    const updateDisplay = () => {
      if (!active) return;
      const nowServerMs = Date.now() + offsetRef.current;
      const formatted = formatServerClock(nowServerMs, timeZoneRef.current);
      setClock({
        ...formatted,
        tz: timeZoneRef.current || 'Server',
      });
    };

    const syncServerTime = async () => {
      const startedAt = Date.now();
      try {
        const res = await fetch('/api/server-config', { cache: 'no-store' });
        if (!res.ok) {
          updateDisplay();
          return;
        }
        const data = (await res.json()) as {
          ServerTime?: number;
          ServerTimeZone?: string;
        };
        const finishedAt = Date.now();
        if (typeof data.ServerTime === 'number' && Number.isFinite(data.ServerTime)) {
          const halfRtt = Math.round((finishedAt - startedAt) / 2);
          offsetRef.current = data.ServerTime + halfRtt - finishedAt;
        }
        if (typeof data.ServerTimeZone === 'string' && data.ServerTimeZone.trim()) {
          timeZoneRef.current = data.ServerTimeZone.trim();
        }
      } catch {
        // 网络异常时平滑回退到已校准偏差或本机时间
      } finally {
        updateDisplay();
      }
    };

    syncServerTime();
    const tickTimer = setInterval(updateDisplay, 1000);
    const resyncTimer = setInterval(syncServerTime, 10 * 60 * 1000);

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        syncServerTime();
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      active = false;
      clearInterval(tickTimer);
      clearInterval(resyncTimer);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, []);

  if (!clock) {
    return (
      <div
        className='flex items-center gap-2 select-none opacity-0'
        aria-hidden='true'
      >
        <Clock className='h-4 w-4 hidden lg:block flex-shrink-0' />
        <div className='flex flex-col items-end justify-center leading-tight font-mono tabular-nums'>
          <span className='text-sm font-semibold tracking-wide'>00:00:00</span>
          <span className='text-[11px] tracking-wide'>00-00-0000</span>
        </div>
      </div>
    );
  }

  return (
    <div
      className='flex items-center gap-2 select-none'
      title={`服务器系统时间 (${clock.tz})`}
    >
      <Clock className='h-4 w-4 text-gray-400 dark:text-gray-500 hidden lg:block flex-shrink-0' />
      <div className='flex flex-col items-end justify-center leading-tight font-mono tabular-nums'>
        <span className='text-sm font-semibold text-gray-800 dark:text-gray-100 tracking-wide'>
          {clock.time}
        </span>
        <span className='text-[11px] text-gray-500 dark:text-gray-400 tracking-wide'>
          {clock.date}
        </span>
      </div>
    </div>
  );
};

// 2. 替换为图片+文字 Logo
const Logo = () => {
  const { siteName } = useSite();
  return (
    <Link
      href='/'
      className='flex items-center justify-center h-full select-none hover:opacity-80 transition-opacity duration-200 gap-2.5'
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src='/logo.png'
        alt={siteName || 'Site Logo'}
        className='h-10 w-auto object-contain drop-shadow-sm'
      />
      <span className="text-lg font-black text-gray-900 dark:text-gray-100 tracking-wider hidden lg:block">
        {siteName}
      </span>
    </Link>
  );
};

interface SidebarProps {
  onToggle?: (collapsed: boolean) => void;
  activePath?: string;
}

declare global {
  interface Window {
    __sidebarCollapsed?: boolean;
  }
}

const Sidebar = ({ onToggle, activePath = '/' }: SidebarProps) => {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  // 3. 初始化状态：默认为 false (展开状态)
  const [isCollapsed, setIsCollapsed] = useState<boolean>(() => {
    if (
      typeof window !== 'undefined' &&
      typeof window.__sidebarCollapsed === 'boolean'
    ) {
      return window.__sidebarCollapsed;
    }
    return false; // 默认展开
  });

  useLayoutEffect(() => {
    const saved = localStorage.getItem('sidebarCollapsed');
    if (saved !== null) {
      const val = JSON.parse(saved);
      setIsCollapsed(val);
      window.__sidebarCollapsed = val;
    } else {
      // 首次加载主动写入展开状态
      localStorage.setItem('sidebarCollapsed', JSON.stringify(false));
      window.__sidebarCollapsed = false;
    }
  }, []);

  useLayoutEffect(() => {
    if (typeof document !== 'undefined') {
      if (isCollapsed) {
        document.documentElement.dataset.sidebarCollapsed = 'true';
      } else {
        delete document.documentElement.dataset.sidebarCollapsed;
      }
    }
  }, [isCollapsed]);

  const [active, setActive] = useState(activePath);

  useEffect(() => {
    if (activePath) {
      setActive(activePath);
    } else {
      const getCurrentFullPath = () => {
        const queryString = searchParams.toString();
        return queryString ? `${pathname}?${queryString}` : pathname;
      };
      const fullPath = getCurrentFullPath();
      setActive(fullPath);
    }
  }, [activePath, pathname, searchParams]);

  const handleToggle = useCallback(() => {
    const newState = !isCollapsed;
    setIsCollapsed(newState);
    localStorage.setItem('sidebarCollapsed', JSON.stringify(newState));
    if (typeof window !== 'undefined') {
      window.__sidebarCollapsed = newState;
    }
    onToggle?.(newState);
  }, [isCollapsed, onToggle]);

  const handleSearchClick = useCallback(() => {
    router.push('/search');
  }, [router]);

  const contextValue = {
    isCollapsed,
  };

  const menuItems = [
    {
      icon: Clover,
      label: '浏览',
      href: '/source-browser',
    },
    {
      icon: Film,
      label: 'TMDB',
      href: '/tmdb-release',
    },
    {
      icon: MessageSquareText,
      label: 'Write Chat',
      href: '/memo',
    },
  ];

  return (
    <SidebarContext.Provider value={contextValue}>
      <div className='hidden md:block'>
        {/* 底部导航主容器 */}
        <aside
          data-sidebar
          className={`fixed bottom-0 left-0 right-0 w-full bg-white/90 backdrop-blur-xl transition-transform duration-300 ease-in-out border-t border-gray-200/50 z-[100] shadow-[0_-10px_30px_rgba(0,0,0,0.05)] dark:bg-gray-900/90 dark:border-gray-700/50 ${
            isCollapsed ? 'translate-y-full' : 'translate-y-0'
          }`}
          style={{
            backdropFilter: 'blur(20px)',
            WebkitBackdropFilter: 'blur(20px)',
          }}
        >
          {/* 4. 展开/收起 提拉按钮：通过添加 hidden 类完全隐藏 */}
          <div className='hidden absolute top-0 left-8 -translate-y-full flex justify-center pointer-events-none'>
            <button
              onClick={handleToggle}
              className='pointer-events-auto flex items-center justify-center gap-1.5 px-4 py-1.5 bg-white/90 dark:bg-gray-900/90 backdrop-blur-md rounded-t-xl border-t border-x border-gray-200/60 dark:border-gray-700/60 shadow-sm text-gray-500 hover:text-green-600 transition-colors dark:text-gray-400 dark:hover:text-green-400 text-xs font-medium'
            >
              <span>{isCollapsed ? '展开导航' : '收起导航'}</span>
              <ChevronUp
                className={`h-4 w-4 transition-transform duration-300 ${
                  isCollapsed ? '' : 'rotate-180'
                }`}
              />
            </button>
          </div>

          {/* 底部栏主体内容：相对定位容器 */}
          <div className='relative flex h-16 items-center px-4 md:px-6 max-w-screen-2xl mx-auto'>
            
            {/* 左侧 Logo */}
            <div className='absolute left-4 md:left-6 h-full flex items-center z-10'>
              <Logo />
            </div>

            {/* 居中导航项：通过增加左右 padding 防止与左右绝对定位的元素重叠 */}
            <nav className='flex w-full items-center justify-center gap-1.5 md:gap-4 overflow-x-auto no-scrollbar px-32 lg:px-48'>
              <Link
                href='/'
                onClick={() => setActive('/')}
                data-active={active === '/'}
                className='group flex items-center justify-center rounded-lg px-2.5 md:px-3 py-2 text-sm text-gray-700 hover:bg-gray-100/50 hover:text-green-600 data-[active=true]:bg-green-500/10 data-[active=true]:text-green-700 font-medium transition-colors duration-200 dark:text-gray-300 dark:hover:text-green-400 dark:data-[active=true]:bg-green-500/10 dark:data-[active=true]:text-green-400 gap-2 flex-shrink-0'
              >
                <Home className='h-4 w-4 text-gray-500 group-hover:text-green-600 data-[active=true]:text-green-700 dark:text-gray-400 dark:group-hover:text-green-400 dark:data-[active=true]:text-green-400' />
                <span>首页</span>
              </Link>
              
              <Link
                href='/search'
                onClick={(e) => {
                  e.preventDefault();
                  handleSearchClick();
                  setActive('/search');
                }}
                data-active={active === '/search'}
                className='group flex items-center justify-center rounded-lg px-2.5 md:px-3 py-2 text-sm text-gray-700 hover:bg-gray-100/50 hover:text-green-600 data-[active=true]:bg-green-500/10 data-[active=true]:text-green-700 font-medium transition-colors duration-200 dark:text-gray-300 dark:hover:text-green-400 dark:data-[active=true]:bg-green-500/10 dark:data-[active=true]:text-green-400 gap-2 flex-shrink-0'
              >
                <Search className='h-4 w-4 text-gray-500 group-hover:text-green-600 data-[active=true]:text-green-700 dark:text-gray-400 dark:group-hover:text-green-400 dark:data-[active=true]:text-green-400' />
                <span>搜索</span>
              </Link>

              {/* 视觉分隔线 */}
              <div className='w-px h-5 bg-gray-300 dark:bg-gray-700 mx-0.5 md:mx-1 flex-shrink-0'></div>

              {menuItems.map((item) => {
                const typeMatch = item.href.match(/type=([^&]+)/)?.[1];
                const tagMatch = item.href.match(/tag=([^&]+)/)?.[1];

                const decodedActive = decodeURIComponent(active);
                const decodedItemHref = decodeURIComponent(item.href);

                const isActive =
                  decodedActive === decodedItemHref ||
                  (decodedActive.startsWith('/douban') &&
                    decodedActive.includes(`type=${typeMatch}`) &&
                    tagMatch &&
                    decodedActive.includes(`tag=${tagMatch}`));
                const Icon = item.icon;
                
                return (
                  <Link
                    key={item.label}
                    href={item.href}
                    onClick={() => setActive(item.href)}
                    data-active={isActive}
                    className='group flex items-center justify-center rounded-lg px-2.5 md:px-3 py-2 text-sm text-gray-700 hover:bg-gray-100/50 hover:text-green-600 data-[active=true]:bg-green-500/10 data-[active=true]:text-green-700 font-medium transition-colors duration-200 dark:text-gray-300 dark:hover:text-green-400 dark:data-[active=true]:bg-green-500/10 dark:data-[active=true]:text-green-400 gap-2 flex-shrink-0'
                  >
                    <Icon className='h-4 w-4 text-gray-500 group-hover:text-green-600 data-[active=true]:text-green-700 dark:text-gray-400 dark:group-hover:text-green-400 dark:data-[active=true]:text-green-400' />
                    <span>{item.label}</span>
                  </Link>
                );
              })}
            </nav>

            {/* 右侧服务器系统时间与日期（上下双行，美式 MM-DD-YYYY） */}
            <div className='absolute right-4 md:right-6 h-full flex items-center z-20'>
              <ServerClock />
            </div>

          </div>
        </aside>

        {/* 占位宽度置为 0 */}
        <div className='w-0 h-0 hidden sidebar-offset'></div>
      </div>
    </SidebarContext.Provider>
  );
};

export default Sidebar;
