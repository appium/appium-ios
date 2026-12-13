import {type PlistDictionary} from '../../../lib/types.js';
import {type ServiceConnection} from '../../../service-connection.js';
import {type SpringboardService as SpringboardInterface} from '../../types.js';
import {BaseService} from '../base-service.js';
import type {InterfaceOrientation} from './types.js';

class SpringBoardService extends BaseService implements SpringboardInterface {
  static readonly RSD_SERVICE_NAME = 'com.apple.springboardservices.shim.remote';
  private _conn: ServiceConnection | null = null;

  async getIconState(): Promise<PlistDictionary> {
    try {
      const req = {
        command: 'getIconState',
        formatVersion: '2',
      };
      return await this.sendRequestAndReceive(req);
    } catch (error) {
      if (error instanceof Error) {
        throw new Error(`Failed to get Icon state: ${error.message}`, {
          cause: error,
        });
      }
      throw error;
    }
  }

  /**
   * TODO: This does not work currently due to a bug in Apple protocol implementation (maybe?)
   * Uncomment tests when it is fixed
   */
  async setIconState(newState: PlistDictionary[] = []): Promise<void> {
    try {
      const req = {
        command: 'setIconState',
        iconState: newState,
      };

      await this.sendRequestAndReceive(req);
    } catch (error) {
      if (error instanceof Error) {
        throw new Error(`Failed to set icon state: ${error.message}`, {
          cause: error,
        });
      }
      throw error;
    }
  }

  async getIconPNGData(bundleID: string): Promise<Buffer> {
    try {
      const req = {
        command: 'getIconPNGData',
        bundleId: bundleID,
      };
      const res = await this.sendRequestAndReceive(req);
      return res.pngData as Buffer;
    } catch (error) {
      if (error instanceof Error) {
        throw new Error(`Failed to get Icon PNG data: ${error.message}`, {
          cause: error,
        });
      }
      throw error;
    }
  }

  /**
   * TODO: This does not work currently due to a bug in Apple protocol implementation
   * Add tests when it is fixed
   */
  async getWallpaperInfo(wallpaperName: string): Promise<PlistDictionary> {
    try {
      const req = {
        command: 'getWallpaperInfo',
        wallpaperName,
      };
      return await this.sendRequestAndReceive(req);
    } catch (error) {
      if (error instanceof Error) {
        throw new Error(`Failed to get wallpaper info: ${error.message}`, {
          cause: error,
        });
      }
      throw error;
    }
  }

  async getWallpaperPreviewImage(wallpaperName: 'homescreen' | 'lockscreen'): Promise<Buffer> {
    try {
      const req = {
        command: 'getWallpaperPreviewImage',
        wallpaperName,
      };
      const res = await this.sendRequestAndReceive(req);
      return res.pngData as Buffer;
    } catch (error) {
      if (error instanceof Error) {
        throw new Error(`Failed to get wallpaper preview image: ${error.message}`, {cause: error});
      }
      throw error;
    }
  }

  async getHomescreenIconMetrics(): Promise<PlistDictionary> {
    try {
      const req = {
        command: 'getHomeScreenIconMetrics',
      };
      return await this.sendRequestAndReceive(req);
    } catch (error) {
      if (error instanceof Error) {
        throw new Error(`Failed to get homescreen icon metrics: ${error.message}`, {cause: error});
      }
      throw error;
    }
  }

  async getInterfaceOrientation(): Promise<InterfaceOrientation> {
    try {
      const req = {
        command: 'getInterfaceOrientation',
      };
      const res = await this.sendRequestAndReceive(req);
      return res.interfaceOrientation as InterfaceOrientation;
    } catch (error) {
      if (error instanceof Error) {
        throw new Error(`Failed to get interface orientation: ${error.message}`, {cause: error});
      }
      throw error;
    }
  }
  /**
   * TODO: This does not work currently due to a bug in Apple protocol implementation
   * Add tests when it is fixed
   */
  async getWallpaperPNGData(wallpaperName: string): Promise<Buffer> {
    try {
      const req = {
        command: 'getHomeScreenWallpaperPNGData',
        wallpaperName,
      };
      const res = await this.sendRequestAndReceive(req);
      return res.pngData as Buffer;
    } catch (error) {
      if (error instanceof Error) {
        throw new Error(`Failed to get wallpaper PNG data: ${error.message}`, {
          cause: error,
        });
      }
      throw error;
    }
  }

  async connectToSpringboardService(): Promise<ServiceConnection> {
    if (this._conn) {
      return this._conn;
    }
    this._conn = await this.startLockdownService(SpringBoardService.RSD_SERVICE_NAME);
    return this._conn;
  }

  /**
   * Close the springboard service connection
   */
  close(): void {
    this._conn?.close();
    this._conn = null;
  }

  /**
   * Sends one request and returns its reply. A failed exchange closes the connection, so a
   * late reply can never be read as the answer to the next request.
   */
  private async sendRequestAndReceive(request: PlistDictionary): Promise<PlistDictionary> {
    const conn = await this.connectToSpringboardService();
    return await conn.sendPlistRequest(request).catch((error: unknown) => {
      this.close();
      throw error;
    });
  }
}

export {SpringBoardService};
