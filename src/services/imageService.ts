import { isTauriEnvironment, storageService } from './storageService.ts';

export function showProductPhotos(scope: Element, onBrokenPhoto?: (productId: string) => void): void {
  scope.querySelectorAll<HTMLImageElement>('img[data-img-pid]').forEach((img) => {
    const showImage = () => img.classList.add('is-loaded');
    const keepPreset = () => {
      const productId = img.dataset.imgPid;
      if (productId) onBrokenPhoto?.(productId);
      img.remove();
    };

    if (img.complete) {
      if (img.naturalWidth > 0) showImage();
      else keepPreset();
    } else {
      img.addEventListener('load', showImage, { once: true });
      img.addEventListener('error', keepPreset, { once: true });
    }
  });
}

const imageMimeTypes: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  svg: 'image/svg+xml',
};

function getImageFileName(reference: string): string | undefined {
  // Keep file access inside data/images, including paths saved by older builds.
  return /^images[/\\]([^/\\:*?"<>|\x00-\x1f]+\.(?:jpe?g|png|webp|svg))$/i.exec(reference)?.[1];
}

function readPreview(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('Không thể đọc ảnh sản phẩm.'));
    reader.readAsDataURL(blob);
  });
}

class ImageService {
  private browserDatabase?: Promise<IDBDatabase>;

  public async prepareProductPhoto(file: File): Promise<{ blob: Blob; previewUrl: string }> {
    const source = URL.createObjectURL(file);
    try {
      const image = new Image();
      image.src = source;
      await image.decode().catch(() => {
        throw new Error('Ảnh không hợp lệ hoặc bị lỗi định dạng.');
      });

      const scale = Math.min(1, 600 / Math.max(image.naturalWidth, image.naturalHeight));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Không thể xử lý ảnh sản phẩm.');

      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const mime = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
      const blob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((result) => {
          if (result) resolve(result);
          else reject(new Error('Không thể tạo tệp ảnh sản phẩm.'));
        }, mime, 0.88);
      });
      return { blob, previewUrl: await readPreview(blob) };
    } finally {
      URL.revokeObjectURL(source);
    }
  }

  public async saveProductPhoto(photo: Blob): Promise<string> {
    const suffix = Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte) =>
      byte.toString(16).padStart(2, '0')
    ).join('');
    const extension = photo.type === 'image/png' ? 'png' : 'jpg';
    const fileName = `prod_${suffix}.${extension}`;
    const reference = `images/${fileName}`;

    if (isTauriEnvironment()) {
      const { mkdir, writeFile, remove } = await import('@tauri-apps/plugin-fs');
      const { join } = await import('@tauri-apps/api/path');
      const directory = await join(storageService.getDataFolderPath(), 'images');
      await mkdir(directory, { recursive: true });
      const path = await join(directory, fileName);
      try {
        await writeFile(path, new Uint8Array(await photo.arrayBuffer()));
      } catch (error) {
        await remove(path).catch(() => {});
        throw error;
      }
    } else {
      await this.accessBrowserImages('readwrite', (store) => store.add(photo, reference));
    }

    return reference;
  }

  public async discardUnsavedProductPhoto(reference: string): Promise<void> {
    const fileName = getImageFileName(reference);
    if (!fileName) return;

    if (isTauriEnvironment()) {
      const { remove } = await import('@tauri-apps/plugin-fs');
      const { join } = await import('@tauri-apps/api/path');
      await remove(await join(storageService.getDataFolderPath(), 'images', fileName));
    } else {
      await this.accessBrowserImages('readwrite', (store) => store.delete(reference));
    }
  }

  public async resolveImageUrl(imageRef?: string): Promise<string | undefined> {
    const reference = imageRef?.trim();
    if (!reference) return undefined;
    if (/^(?:data:image\/|https?:\/\/)/i.test(reference)) return reference;

    const fileName = getImageFileName(reference);
    if (!fileName) return undefined;

    try {
      if (isTauriEnvironment()) {
        const { readFile } = await import('@tauri-apps/plugin-fs');
        const { join } = await import('@tauri-apps/api/path');
        const bytes = await readFile(await join(storageService.getDataFolderPath(), 'images', fileName));
        const extension = fileName.split('.').pop()?.toLowerCase() ?? '';
        return await readPreview(new Blob([bytes], { type: imageMimeTypes[extension] }));
      }

      const blob: unknown = await this.accessBrowserImages('readonly', (store) =>
        store.get(`images/${fileName}`)
      );
      return blob instanceof Blob ? await readPreview(blob) : undefined;
    } catch (error) {
      console.warn('Không thể đọc ảnh sản phẩm:', reference, error);
      return undefined;
    }
  }

  private async accessBrowserImages<T>(
    mode: IDBTransactionMode,
    action: (store: IDBObjectStore) => IDBRequest<T>
  ): Promise<T> {
    this.browserDatabase ??= new Promise((resolve, reject) => {
      const request = indexedDB.open('munkek-product-images', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('images');
      request.onsuccess = () => {
        const database = request.result;
        database.onversionchange = () => {
          database.close();
          this.browserDatabase = undefined;
        };
        resolve(database);
      };
      request.onerror = () => reject(request.error);
    });

    let database: IDBDatabase;
    try {
      database = await this.browserDatabase;
    } catch (error) {
      this.browserDatabase = undefined;
      throw error;
    }

    return new Promise((resolve, reject) => {
      const transaction = database.transaction('images', mode);
      const request = action(transaction.objectStore('images'));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(transaction.error ?? request.error ?? new Error('Không thể lưu trữ ảnh.'));
    });
  }
}

export const imageService = new ImageService();
