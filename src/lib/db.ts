/* eslint-disable no-console, @typescript-eslint/no-explicit-any, @typescript-eslint/no-non-null-assertion */

import { AdminConfig } from './admin.types';
import { RedisStorage } from './redis.db';
import { AddMemoOptions, Favorite, IStorage, Memo, PlayRecord, UpdateMemoPatch } from './types';

// 跳过片头片尾的类型定义
export interface SkipConfig {
  enable: boolean;
  intro_time: number;
  outro_time: number;
}

// storage type 常量: 'localstorage' | 'redis'，默认 'localstorage'
const STORAGE_TYPE =
  (process.env.NEXT_PUBLIC_STORAGE_TYPE as
    | 'localstorage'
    | 'redis'
    | undefined) || 'localstorage';

// 创建存储实例
function createStorage(): IStorage {
  switch (STORAGE_TYPE) {
    case 'redis':
      return new RedisStorage();
    case 'localstorage':
    default:
      // 默认返回内存实现，保证本地开发可用
      return null as unknown as IStorage;
  }
}

// 单例存储实例
let storageInstance: IStorage | null = null;

export function getStorage(): IStorage {
  if (!storageInstance) {
    storageInstance = createStorage();
  }
  return storageInstance;
}

// 工具函数：生成存储key
export function generateStorageKey(source: string, id: string): string {
  return `${source}+${id}`;
}

// 导出便捷方法
export class DbManager {
  private storage: IStorage;

  constructor() {
    this.storage = getStorage();
  }

  // 播放记录相关方法
  async getPlayRecord(
    userName: string,
    source: string,
    id: string
  ): Promise<PlayRecord | null> {
    const key = generateStorageKey(source, id);
    return this.storage.getPlayRecord(userName, key);
  }

  async savePlayRecord(
    userName: string,
    source: string,
    id: string,
    record: PlayRecord
  ): Promise<void> {
    const key = generateStorageKey(source, id);
    await this.storage.setPlayRecord(userName, key, record);
  }

  async getAllPlayRecords(userName: string): Promise<{
    [key: string]: PlayRecord;
  }> {
    return this.storage.getAllPlayRecords(userName);
  }

  async countPlayRecords(userName: string): Promise<number> {
    if (this.storage && typeof this.storage.countPlayRecords === 'function') {
      return this.storage.countPlayRecords(userName);
    }
    const all = await this.getAllPlayRecords(userName);
    return Object.keys(all).length;
  }

  async deletePlayRecord(
    userName: string,
    source: string,
    id: string
  ): Promise<void> {
    const key = generateStorageKey(source, id);
    await this.storage.deletePlayRecord(userName, key);
  }

  async deleteAllPlayRecords(userName: string): Promise<void> {
    if (this.storage && typeof this.storage.deleteAllPlayRecords === 'function') {
      await this.storage.deleteAllPlayRecords(userName);
      return;
    }
    const all = await this.getAllPlayRecords(userName);
    await Promise.all(
      Object.keys(all).map((k) => this.storage.deletePlayRecord(userName, k))
    );
  }

  // 收藏相关方法
  async getFavorite(
    userName: string,
    source: string,
    id: string
  ): Promise<Favorite | null> {
    const key = generateStorageKey(source, id);
    return this.storage.getFavorite(userName, key);
  }

  async saveFavorite(
    userName: string,
    source: string,
    id: string,
    favorite: Favorite
  ): Promise<void> {
    const key = generateStorageKey(source, id);
    await this.storage.setFavorite(userName, key, favorite);
  }

  async getAllFavorites(
    userName: string
  ): Promise<{ [key: string]: Favorite }> {
    return this.storage.getAllFavorites(userName);
  }

  async countFavorites(userName: string): Promise<number> {
    if (this.storage && typeof this.storage.countFavorites === 'function') {
      return this.storage.countFavorites(userName);
    }
    const all = await this.getAllFavorites(userName);
    return Object.keys(all).length;
  }

  async deleteFavorite(
    userName: string,
    source: string,
    id: string
  ): Promise<void> {
    const key = generateStorageKey(source, id);
    await this.storage.deleteFavorite(userName, key);
  }

  async deleteAllFavorites(userName: string): Promise<void> {
    if (this.storage && typeof this.storage.deleteAllFavorites === 'function') {
      await this.storage.deleteAllFavorites(userName);
      return;
    }
    const all = await this.getAllFavorites(userName);
    await Promise.all(
      Object.keys(all).map((k) => this.storage.deleteFavorite(userName, k))
    );
  }

  async isFavorited(
    userName: string,
    source: string,
    id: string
  ): Promise<boolean> {
    const favorite = await this.getFavorite(userName, source, id);
    return favorite !== null;
  }

  // ---------- 用户相关 ----------
  async registerUser(userName: string, password: string): Promise<void> {
    await this.storage.registerUser(userName, password);
  }

  async verifyUser(userName: string, password: string): Promise<boolean> {
    return this.storage.verifyUser(userName, password);
  }

  // 检查用户是否已存在
  async checkUserExist(userName: string): Promise<boolean> {
    return this.storage.checkUserExist(userName);
  }

  // 修改密码与删除用户
  async changePassword(userName: string, newPassword: string): Promise<void> {
    if (this.storage && typeof this.storage.changePassword === 'function') {
      await this.storage.changePassword(userName, newPassword);
    }
  }

  async deleteUser(userName: string): Promise<void> {
    if (this.storage && typeof this.storage.deleteUser === 'function') {
      await this.storage.deleteUser(userName);
    }
  }

  // ---------- 搜索历史 ----------
  async getSearchHistory(userName: string): Promise<string[]> {
    return this.storage.getSearchHistory(userName);
  }

  async addSearchHistory(userName: string, keyword: string): Promise<void> {
    await this.storage.addSearchHistory(userName, keyword);
  }

  async deleteSearchHistory(userName: string, keyword?: string): Promise<void> {
    await this.storage.deleteSearchHistory(userName, keyword);
  }

  // 获取全部用户名
  async getAllUsers(): Promise<string[]> {
    if (typeof (this.storage as any).getAllUsers === 'function') {
      return (this.storage as any).getAllUsers();
    }
    return [];
  }

  // ---------- 管理员配置 ----------
  async getAdminConfig(): Promise<AdminConfig | null> {
    if (typeof (this.storage as any).getAdminConfig === 'function') {
      return (this.storage as any).getAdminConfig();
    }
    return null;
  }

  async saveAdminConfig(config: AdminConfig): Promise<void> {
    if (typeof (this.storage as any).setAdminConfig === 'function') {
      await (this.storage as any).setAdminConfig(config);
    }
  }

  // ---------- Cron 游标 ----------
  async getCronCursor(): Promise<number> {
    if (this.storage && typeof this.storage.getCronCursor === 'function') {
      return this.storage.getCronCursor();
    }
    return 0;
  }

  async setCronCursor(cursor: number): Promise<void> {
    if (this.storage && typeof this.storage.setCronCursor === 'function') {
      await this.storage.setCronCursor(cursor);
    }
  }

  async acquireCronLock(token: string, ttlMs: number): Promise<boolean> {
    if (this.storage && typeof this.storage.acquireCronLock === 'function') {
      return this.storage.acquireCronLock(token, ttlMs);
    }
    return true;
  }

  async releaseCronLock(token: string): Promise<void> {
    if (this.storage && typeof this.storage.releaseCronLock === 'function') {
      await this.storage.releaseCronLock(token);
    }
  }

  // =========================================================================
  // 跳过片头片尾配置 (单剧集记忆)
  // =========================================================================

  async getSkipConfig(
    userName: string,
    source: string,
    id: string
  ): Promise<SkipConfig | null> {
    const key = generateStorageKey(source, id);
    if (this.storage && typeof (this.storage as any).getSkipConfig === 'function') {
      return (this.storage as any).getSkipConfig(userName, key);
    }
    return null;
  }

  async setSkipConfig(
    userName: string,
    source: string,
    id: string,
    config: SkipConfig
  ): Promise<void> {
    const key = generateStorageKey(source, id);
    if (this.storage && typeof (this.storage as any).setSkipConfig === 'function') {
      await (this.storage as any).setSkipConfig(userName, key, config);
    }
  }

  async getAllSkipConfigs(
    userName: string
  ): Promise<{ [key: string]: SkipConfig }> {
    if (this.storage && typeof (this.storage as any).getAllSkipConfigs === 'function') {
      return (this.storage as any).getAllSkipConfigs(userName);
    }
    return {};
  }

  async countSkipConfigs(userName: string): Promise<number> {
    if (this.storage && typeof this.storage.countSkipConfigs === 'function') {
      return this.storage.countSkipConfigs(userName);
    }
    const all = await this.getAllSkipConfigs(userName);
    return Object.keys(all).length;
  }

  async deleteSkipConfig(
    userName: string,
    source: string,
    id: string
  ): Promise<void> {
    const key = generateStorageKey(source, id);
    if (this.storage && typeof (this.storage as any).deleteSkipConfig === 'function') {
      await (this.storage as any).deleteSkipConfig(userName, key);
    }
  }

  // =========================================================================
  // 便利贴功能 (Memos)
  // =========================================================================

  async getMemos(userName: string, isAdmin = false): Promise<Memo[]> {
    if (this.storage && typeof (this.storage as any).getMemos === 'function') {
      return (this.storage as any).getMemos(userName, isAdmin);
    }
    return [];
  }

  async addMemo(
    userName: string,
    content: string,
    options?: AddMemoOptions
  ): Promise<Memo | null> {
    if (this.storage && typeof (this.storage as any).addMemo === 'function') {
      return await (this.storage as any).addMemo(userName, content, options);
    }
    return null;
  }

  async updateMemo(
    userName: string,
    memoId: number,
    patch: UpdateMemoPatch,
    isAdmin = false,
    isOwner = false
  ): Promise<Memo | null> {
    if (this.storage && typeof (this.storage as any).updateMemo === 'function') {
      return await (this.storage as any).updateMemo(
        userName,
        memoId,
        patch,
        isAdmin,
        isOwner
      );
    }
    return null;
  }

  async deleteMemo(userName: string, memoId: number, isAdmin = false): Promise<boolean> {
    if (this.storage && typeof (this.storage as any).deleteMemo === 'function') {
      return await (this.storage as any).deleteMemo(userName, memoId, isAdmin);
    }
    return false;
  }

  async trimMemos(maxMemos: number): Promise<number> {
    if (this.storage && typeof (this.storage as any).trimMemos === 'function') {
      return await (this.storage as any).trimMemos(maxMemos);
    }
    return 0;
  }

  // =========================================================================
  // 向下透传全局分布式限流功能
  // =========================================================================

  async checkRateLimit(key: string, limit: number, windowMs: number): Promise<boolean> {
    if (this.storage && typeof (this.storage as any).checkRateLimit === 'function') {
      return await (this.storage as any).checkRateLimit(key, limit, windowMs);
    }
    return true;
  }

  async resetRateLimit(key: string): Promise<void> {
    if (this.storage && typeof (this.storage as any).resetRateLimit === 'function') {
      await (this.storage as any).resetRateLimit(key);
    }
  }
}

// 导出默认实例
export const db = new DbManager();
